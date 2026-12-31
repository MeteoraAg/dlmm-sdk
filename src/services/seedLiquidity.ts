import Decimal from "decimal.js";
import {
  decodeToken,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTokenSize,
  getTransferCheckedInstruction,
} from "@solana-program/token-2022";
import { Address, Instruction, TransactionSigner } from "@solana/kit";
import {
  BASIS_POINT_MAX,
  DEFAULT_BIN_PER_POSITION,
  MINIMUM_LIQUIDITY,
  U64_MAX,
} from "../constants";
import type { DLMM } from "../dlmm";
import {
  decodePositionV2,
  getAddLiquidity2Instruction,
  getAddLiquidityOneSidePrecise2Instruction,
  getBinArrayBitmapExtensionSize,
  getBinArraySize,
  getInitializePositionByOperatorInstruction,
  getPositionV2Size,
} from "../generated";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { deriveBinArray, derivePosition } from "../helpers/derive";
import {
  getBinArrayAccountMetasCoverage,
  getBinArrayIndexesCoverage,
} from "../helpers/position";
import { getOrCreateATAInstruction } from "../helpers/token";
import {
  calculateTransferFeeIncludedAmount,
  resolveTransferHook,
} from "../helpers/token2022";
import {
  compressBinAmount,
  distributeAmountToCompressedBinsByRatio,
  findOptimumDecompressMultiplier,
  generateAmountForBinRange,
  getPositionCount,
} from "../math/binDistribution";
import {
  getBinIdFromPrice,
  getPricePerLamport,
  getQPriceFromId,
} from "../math/price";
import {
  CompressedBinDepositAmounts,
  RemainingAccountsInfoSlice,
  SeedLiquidityCostBreakdown,
  SeedLiquidityResponse,
  SeedLiquiditySingleBinResponse,
} from "../types";
import {
  getEventAccounts,
  getRentExemptions,
  getTokenAccounts,
  initializeBinArrayInstruction,
  initializeBitmapExtensionInstruction,
  prepareUserTokens,
  withRemainingAccounts,
} from "./common";
import { resolveTokenTransferHook } from "./transferHook";

function emptyCostBreakdown(): SeedLiquidityCostBreakdown {
  return {
    tokenOwnerProveAssociatedTokenAccountLamports: 0n,
    totalBinArraysCount: 0n,
    totalBinArraysLamports: 0n,
    totalPositionCount: 0n,
    totalPositionLamports: 0n,
    binArrayBitmapLamports: 0n,
  };
}

/** The rent-exempt minimum of the accounts that seeding can create. */
async function getSeedRents(dlmm: DLMM) {
  const [binArray, position, tokenAccount, bitmapExtension] =
    await getRentExemptions(dlmm.rpc, [
      getBinArraySize(),
      getPositionV2Size(),
      getTokenSize(),
      getBinArrayBitmapExtensionSize(),
    ]);
  return { binArray, position, tokenAccount, bitmapExtension };
}

/** Sends the smallest amount of token X to the position owner, which proves that the operator controls it. */
async function getProveOwnershipInstruction(
  dlmm: DLMM,
  operator: TransactionSigner,
  operatorTokenX: Address,
  positionOwner: Address,
  positionOwnerTokenX: Address,
): Promise<Instruction> {
  const transferIx = getTransferCheckedInstruction(
    {
      source: operatorTokenX,
      mint: dlmm.lbPair.tokenXMint,
      destination: positionOwnerTokenX,
      authority: operator,
      amount: calculateTransferFeeIncludedAmount(
        1n,
        dlmm.tokenX.mint,
        dlmm.clock.epoch,
      ).amount,
      decimals: dlmm.tokenX.mint.data.decimals,
    },
    { programAddress: dlmm.tokenX.owner },
  );
  const transferHookAccounts = await resolveTransferHook(
    dlmm.rpc,
    dlmm.tokenX.mint,
    {
      source: operatorTokenX,
      destination: positionOwnerTokenX,
      authority: operator.address,
      recipient: positionOwner,
    },
  );
  return withRemainingAccounts(transferIx, transferHookAccounts);
}

/** Deposits `amount` of token X, plus its transfer fee, into one bin. */
async function getDepositTokenXInstruction(
  dlmm: DLMM,
  {
    position,
    binId,
    amount,
    binArrayBitmapExtension,
    operator,
    userTokenX,
    userTokenY,
  }: {
    position: Address;
    binId: number;
    amount: bigint;
    binArrayBitmapExtension: Address | undefined;
    operator: TransactionSigner;
    userTokenX: Address;
    userTokenY: Address;
  },
): Promise<Instruction> {
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(operator.address, "toPool", "toPool");

  const addLiquidityIx = getAddLiquidity2Instruction(
    {
      position,
      lbPair: dlmm.pubkey,
      binArrayBitmapExtension,
      userTokenX,
      userTokenY,
      ...getTokenAccounts(dlmm),
      sender: operator,
      ...(await getEventAccounts(dlmm)),
      liquidityParameter: {
        amountX: calculateTransferFeeIncludedAmount(
          amount,
          dlmm.tokenX.mint,
          dlmm.clock.epoch,
        ).amount,
        amountY: 0n,
        binLiquidityDist: [
          {
            binId,
            distributionX: BASIS_POINT_MAX,
            distributionY: BASIS_POINT_MAX,
          },
        ],
      },
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  return withRemainingAccounts(addLiquidityIx, [
    ...transferHookAccounts,
    ...(await getBinArrayAccountMetasCoverage(
      binId,
      binId,
      dlmm.pubkey,
      dlmm.programAddress,
    )),
  ]);
}

export async function seedLiquidity(
  dlmm: DLMM,
  owner: Address,
  seedAmount: bigint,
  curvature: number,
  minPrice: number,
  maxPrice: number,
  base: TransactionSigner,
  payer: TransactionSigner,
  feeOwner: Address,
  operator: TransactionSigner,
  lockReleasePoint: bigint,
  shouldSeedPositionOwner: boolean = false,
  throwOnBinBelowMinimumLiquidity: boolean = false,
): Promise<SeedLiquidityResponse> {
  const costBreakdown = emptyCostBreakdown();

  const toLamportMultiplier = new Decimal(
    10 ** (dlmm.tokenY.mint.data.decimals - dlmm.tokenX.mint.data.decimals),
  );

  const minPricePerLamport = new Decimal(minPrice).mul(toLamportMultiplier);
  const maxPricePerLamport = new Decimal(maxPrice).mul(toLamportMultiplier);

  const minBinId = getBinIdFromPrice(
    minPricePerLamport,
    dlmm.lbPair.binStep,
    false,
  );

  const maxBinId = getBinIdFromPrice(
    maxPricePerLamport,
    dlmm.lbPair.binStep,
    true,
  );

  if (minBinId < dlmm.lbPair.activeId) {
    throw new Error("minPrice < current pair price");
  }

  if (minBinId >= maxBinId) {
    throw new Error("Price range too small");
  }

  const k = 1.0 / curvature;

  const binDepositAmount = generateAmountForBinRange(
    seedAmount,
    dlmm.lbPair.binStep,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
    minBinId,
    maxBinId,
    k,
  );

  const decompressMultiplier = findOptimumDecompressMultiplier(
    binDepositAmount,
    dlmm.tokenX.mint.data.decimals,
  );

  const { compressedBinAmount, compressionLoss } = compressBinAmount(
    binDepositAmount,
    decompressMultiplier,
  );

  const { newCompressedBinAmount: compressedBinDepositAmount, loss } =
    distributeAmountToCompressedBinsByRatio(
      compressedBinAmount,
      compressionLoss,
      decompressMultiplier,
      BigInt(2 ** 32 - 1),
    );
  let finalLoss = loss;

  // The program rejects a bin deposit below the minimum liquidity. Unless told to throw, it joins the leftover in the last bin
  for (const [binId, compressed] of compressedBinDepositAmount) {
    const amount = compressed * decompressMultiplier;
    if (
      amount * getQPriceFromId(binId, dlmm.lbPair.binStep) <
      MINIMUM_LIQUIDITY
    ) {
      if (throwOnBinBelowMinimumLiquidity) {
        throw new Error(
          `Deposit of bin ${binId} is below the minimum liquidity`,
        );
      }
      finalLoss = finalLoss + amount;
      compressedBinDepositAmount.set(binId, 0n);
    }
  }

  const lastBinId = maxBinId - 1;
  const lastBinAmount =
    compressedBinDepositAmount.get(lastBinId)! * decompressMultiplier +
    finalLoss;

  if (
    finalLoss !== 0n &&
    lastBinAmount * getQPriceFromId(lastBinId, dlmm.lbPair.binStep) <
      MINIMUM_LIQUIDITY
  ) {
    throw new Error(
      "The amount left for the last bin is below the minimum liquidity",
    );
  }

  const positionCount = getPositionCount(minBinId, maxBinId - 1);
  const rents = await getSeedRents(dlmm);

  const [seederTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner: operator.address,
    tokenProgram: dlmm.tokenX.owner,
  });

  const [seederTokenY] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenYMint,
    owner: operator.address,
    tokenProgram: dlmm.tokenY.owner,
  });

  const [ownerTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner,
    tokenProgram: dlmm.tokenX.owner,
  });

  const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );

  const eventAccounts = await getEventAccounts(dlmm);

  const sendPositionOwnerTokenProveIxs: Instruction[] = [];
  const initializeBinArraysAndPositionIxs: Instruction[][] = [];
  const addLiquidityIxs: Instruction[][] = [];
  const appendedInitBinArrayIx = new Set<Address>();
  let appendedInitBinArrayBitmap = false;

  if (shouldSeedPositionOwner) {
    const [positionOwnerTokenX] = await chunkedGetMultipleAccountInfos(
      dlmm.rpc,
      [ownerTokenX],
    );

    const requireTokenProve =
      !positionOwnerTokenX.exists ||
      decodeToken(positionOwnerTokenX).data.amount === 0n;

    if (requireTokenProve) {
      if (!positionOwnerTokenX.exists) {
        costBreakdown.tokenOwnerProveAssociatedTokenAccountLamports +=
          rents.tokenAccount;
      }

      sendPositionOwnerTokenProveIxs.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: ownerTokenX,
          owner,
          mint: dlmm.lbPair.tokenXMint,
          tokenProgram: dlmm.tokenX.owner,
        }),
        await getProveOwnershipInstruction(
          dlmm,
          operator,
          seederTokenX,
          owner,
          ownerTokenX,
        ),
      );
    }
  }

  const transferHookAccountMetas = await resolveTokenTransferHook(
    dlmm,
    dlmm.tokenX,
    "toPool",
    operator.address,
  );
  const slices: RemainingAccountsInfoSlice[] = [
    {
      accountsType: {
        __kind: "TransferHookX",
      },
      length: transferHookAccountMetas.length,
    },
  ];

  for (let i = 0; i < positionCount; i++) {
    const lowerBinId = minBinId + Number(DEFAULT_BIN_PER_POSITION) * i;
    const upperBinId = lowerBinId + Number(DEFAULT_BIN_PER_POSITION) - 1;

    const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
      lowerBinId,
      upperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    const binArrayIndexes = getBinArrayIndexesCoverage(lowerBinId, upperBinId);

    const [positionPda] = await derivePosition(
      dlmm.pubkey,
      base.address,
      lowerBinId,
      Number(DEFAULT_BIN_PER_POSITION),
      dlmm.programAddress,
    );

    const accounts = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      ...binArrayAccountMetas.map((acc) => acc.address),
      positionPda,
    ]);

    let instructions: Instruction[] = [];

    for (let j = 0; j < binArrayAccountMetas.length; j++) {
      const pubkey = binArrayAccountMetas[j].address;
      const index = binArrayIndexes[j];

      if (!accounts[j].exists && !appendedInitBinArrayIx.has(pubkey)) {
        costBreakdown.totalBinArraysCount += 1n;
        costBreakdown.totalBinArraysLamports += rents.binArray;

        instructions.push(
          initializeBinArrayInstruction(
            dlmm,
            { address: pubkey, index },
            payer,
          ),
        );
        appendedInitBinArrayIx.add(pubkey);
      }
    }

    const positionAccount = accounts[binArrayAccountMetas.length];
    if (!positionAccount.exists) {
      costBreakdown.totalPositionCount += 1n;
      costBreakdown.totalPositionLamports += rents.position;

      instructions.push(
        getInitializePositionByOperatorInstruction(
          {
            lbPair: dlmm.pubkey,
            position: positionPda,
            base,
            owner,
            operator,
            operatorTokenX: seederTokenX,
            ownerTokenX,
            payer,
            ...eventAccounts,
            lowerBinId,
            width: Number(DEFAULT_BIN_PER_POSITION),
            feeOwner,
            lockReleasePoint,
          },
          { programAddress: dlmm.programAddress },
        ),
      );
    }

    if (instructions.length > 0) {
      initializeBinArraysAndPositionIxs.push(instructions);
      instructions = [];
    }

    const positionDeposited =
      positionAccount.exists &&
      decodePositionV2(positionAccount).data.liquidityShares.reduce(
        (total, cur) => total + cur,
        0n,
      ) > 0n;

    if (!positionDeposited) {
      const overflowDefaultBinArrayBitmap = binArrayIndexes.some(
        isOverflowDefaultBinArrayBitmap,
      );
      if (
        overflowDefaultBinArrayBitmap &&
        !dlmm.binArrayBitmapExtension &&
        !appendedInitBinArrayBitmap
      ) {
        initializeBinArraysAndPositionIxs.push([
          initializeBitmapExtensionInstruction(
            dlmm,
            binArrayBitmapExtension,
            payer,
          ),
        ]);

        appendedInitBinArrayBitmap = true;
        costBreakdown.binArrayBitmapLamports += rents.bitmapExtension;
      }
      const positionBitmapExtension = overflowDefaultBinArrayBitmap
        ? binArrayBitmapExtension
        : undefined;

      const cappedUpperBinId = Math.min(upperBinId, maxBinId - 1);

      const bins: CompressedBinDepositAmounts = [];

      for (let binId = lowerBinId; binId <= cappedUpperBinId; binId++) {
        const amount = compressedBinDepositAmount.get(binId);
        if (amount !== 0n) {
          bins.push({
            binId,
            amount: Number(amount),
          });
        }
      }

      if (bins.length > 0) {
        const addLiquidityOneSidePreciseIx =
          getAddLiquidityOneSidePrecise2Instruction(
            {
              position: positionPda,
              lbPair: dlmm.pubkey,
              binArrayBitmapExtension: positionBitmapExtension,
              userToken: seederTokenX,
              reserve: dlmm.lbPair.reserveX,
              tokenMint: dlmm.lbPair.tokenXMint,
              sender: operator,
              tokenProgram: dlmm.tokenX.owner,
              ...eventAccounts,
              liquidityParameter: {
                bins,
                decompressMultiplier,
                maxAmount: U64_MAX,
              },
              remainingAccountsInfo: { slices },
            },
            { programAddress: dlmm.programAddress },
          );

        instructions.push(
          withRemainingAccounts(addLiquidityOneSidePreciseIx, [
            ...transferHookAccountMetas,
            ...(await getBinArrayAccountMetasCoverage(
              bins[0].binId,
              bins[bins.length - 1].binId,
              dlmm.pubkey,
              dlmm.programAddress,
            )),
          ]),
        );
      }

      if (i + 1 >= positionCount && finalLoss !== 0n) {
        const { ix: createSeederTokenYIx } = await getOrCreateATAInstruction(
          dlmm.rpc,
          dlmm.tokenY.publicKey,
          operator.address,
          dlmm.tokenY.owner,
          payer,
        );
        if (createSeederTokenYIx) {
          initializeBinArraysAndPositionIxs.push([createSeederTokenYIx]);
        }

        instructions.push(
          await getDepositTokenXInstruction(dlmm, {
            position: positionPda,
            binId: cappedUpperBinId,
            amount: finalLoss,
            binArrayBitmapExtension: positionBitmapExtension,
            operator,
            userTokenX: seederTokenX,
            userTokenY: seederTokenY,
          }),
        );
      }

      if (instructions.length > 0) {
        addLiquidityIxs.push(instructions);
      }
    }
  }

  return {
    sendPositionOwnerTokenProveIxs,
    initializeBinArraysAndPositionIxs,
    addLiquidityIxs,
    costBreakdown,
  };
}

export async function seedLiquiditySingleBin(
  dlmm: DLMM,
  payer: TransactionSigner,
  base: TransactionSigner,
  seedAmount: bigint,
  price: number,
  roundingUp: boolean,
  positionOwner: Address,
  feeOwner: Address,
  operator: TransactionSigner,
  lockReleasePoint: bigint,
  shouldSeedPositionOwner: boolean = false,
): Promise<SeedLiquiditySingleBinResponse> {
  const costBreakdown = emptyCostBreakdown();
  const rents = await getSeedRents(dlmm);

  const pricePerLamport = getPricePerLamport(
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
    price,
  );
  const binId = getBinIdFromPrice(
    pricePerLamport,
    dlmm.lbPair.binStep,
    !roundingUp,
  );

  const [positionPda] = await derivePosition(
    dlmm.pubkey,
    base.address,
    binId,
    1,
    dlmm.programAddress,
  );

  const binArrayIndex = binIdToBinArrayIndex(binId);
  const [binArrayKey] = await deriveBinArray(
    dlmm.pubkey,
    binArrayIndex,
    dlmm.programAddress,
  );

  const {
    userTokens: [userTokenX, userTokenY],
    preInstructions,
  } = await prepareUserTokens(
    dlmm,
    operator,
    [{ token: dlmm.tokenX }, { token: dlmm.tokenY }],
    payer,
  );

  const [bitmapExtensionPda] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );

  const [binArrayAccount, positionAccount, bitmapExtensionAccount] =
    await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArrayKey,
      positionPda,
      bitmapExtensionPda,
    ]);

  const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(binArrayIndex)
    ? bitmapExtensionPda
    : undefined;
  if (binArrayBitmapExtension && !bitmapExtensionAccount.exists) {
    preInstructions.push(
      initializeBitmapExtensionInstruction(
        dlmm,
        binArrayBitmapExtension,
        payer,
      ),
    );

    costBreakdown.binArrayBitmapLamports += rents.bitmapExtension;
  }

  const [positionOwnerTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner: positionOwner,
    tokenProgram: dlmm.tokenX.owner,
  });

  if (shouldSeedPositionOwner) {
    const [positionOwnerTokenXAccount] = await chunkedGetMultipleAccountInfos(
      dlmm.rpc,
      [positionOwnerTokenX],
    );

    if (!positionOwnerTokenXAccount.exists) {
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: positionOwnerTokenX,
          owner: positionOwner,
          mint: dlmm.lbPair.tokenXMint,
          tokenProgram: dlmm.tokenX.owner,
        }),
      );
      costBreakdown.tokenOwnerProveAssociatedTokenAccountLamports +=
        rents.tokenAccount;
    }

    if (
      !positionOwnerTokenXAccount.exists ||
      decodeToken(positionOwnerTokenXAccount).data.amount === 0n
    ) {
      preInstructions.push(
        await getProveOwnershipInstruction(
          dlmm,
          operator,
          userTokenX,
          positionOwner,
          positionOwnerTokenX,
        ),
      );
    }
  }

  if (!binArrayAccount.exists) {
    preInstructions.push(
      initializeBinArrayInstruction(
        dlmm,
        { address: binArrayKey, index: binArrayIndex },
        payer,
      ),
    );

    costBreakdown.totalBinArraysCount += 1n;
    costBreakdown.totalBinArraysLamports += rents.binArray;
  }

  if (!positionAccount.exists) {
    preInstructions.push(
      getInitializePositionByOperatorInstruction(
        {
          payer,
          base,
          position: positionPda,
          lbPair: dlmm.pubkey,
          owner: positionOwner,
          operator,
          operatorTokenX: userTokenX,
          ownerTokenX: positionOwnerTokenX,
          ...(await getEventAccounts(dlmm)),
          lowerBinId: binId,
          width: 1,
          feeOwner,
          lockReleasePoint,
        },
        { programAddress: dlmm.programAddress },
      ),
    );

    costBreakdown.totalPositionCount += 1n;
    costBreakdown.totalPositionLamports += rents.position;
  }

  const depositLiquidityIx = await getDepositTokenXInstruction(dlmm, {
    position: positionPda,
    binId,
    amount: seedAmount,
    binArrayBitmapExtension,
    operator,
    userTokenX,
    userTokenY,
  });

  return {
    instructions: [...preInstructions, depositLiquidityIx],
    costBreakdown,
  };
}
