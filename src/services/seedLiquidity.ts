import Decimal from "decimal.js";
import {
  decodeToken,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token-2022";
import {
  AccountRole,
  Address,
  address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import {
  BASIS_POINT_MAX,
  BIN_ARRAY_BITMAP_FEE_BN,
  BIN_ARRAY_FEE_BN,
  DEFAULT_BIN_PER_POSITION,
  MINIMUM_LIQUIDITY,
  POSITION_FEE_BN,
  TOKEN_ACCOUNT_FEE_BN,
  U64_MAX,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  decodePositionV2,
  getAddLiquidity2Instruction,
  getAddLiquidityOneSidePrecise2Instruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getInitializePositionByOperatorInstruction,
} from "../generated";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import {
  deriveBinArray,
  deriveEventAuthority,
  derivePosition,
} from "../helpers/derive";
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
  BinLiquidityDistribution,
  CompressedBinDepositAmounts,
  LiquidityParameter,
  RemainingAccountsInfoSlice,
  SeedLiquidityResponse,
  SeedLiquiditySingleBinResponse,
} from "../types";
import { resolveTokenTransferHook } from "./transferHook";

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
  let tokenOwnerProveAssociatedTokenAccountLamports = 0n;
  let totalPositionCount = 0n;
  let totalPositionLamports = 0n;
  let totalBinArraysCount = 0n;
  let totalBinArraysLamports = 0n;
  let binArrayBitmapLamports = 0n;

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

  // Generate amount for each bin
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

  let { compressedBinAmount, compressionLoss } = compressBinAmount(
    binDepositAmount,
    decompressMultiplier,
  );

  // Distribute loss after compression back to bins based on bin ratio with total deposited amount
  let { newCompressedBinAmount: compressedBinDepositAmount, loss: finalLoss } =
    distributeAmountToCompressedBinsByRatio(
      compressedBinAmount,
      compressionLoss,
      decompressMultiplier,
      BigInt(2 ** 32 - 1), // u32
    );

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
    compressedBinDepositAmount.get(lastBinId) * decompressMultiplier +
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

  // This amount will be deposited to the last bin without compression
  const positionCount = getPositionCount(minBinId, maxBinId - 1);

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

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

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

    let requireTokenProve = false;

    if (positionOwnerTokenX.exists) {
      const ownerTokenXState = decodeToken(positionOwnerTokenX).data;

      requireTokenProve = ownerTokenXState.amount == 0n;
    } else {
      requireTokenProve = true;
    }

    if (requireTokenProve) {
      if (!positionOwnerTokenX.exists) {
        tokenOwnerProveAssociatedTokenAccountLamports =
          tokenOwnerProveAssociatedTokenAccountLamports + TOKEN_ACCOUNT_FEE_BN;
      }

      const initPositionOwnerTokenX =
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: ownerTokenX,
          owner,
          mint: dlmm.lbPair.tokenXMint,
          tokenProgram: dlmm.tokenX.owner,
        });

      const proveAmount = calculateTransferFeeIncludedAmount(
        1n,
        dlmm.tokenX.mint,
        dlmm.clock.epoch,
      ).amount;

      sendPositionOwnerTokenProveIxs.push(initPositionOwnerTokenX);

      const transferIx = getTransferCheckedInstruction(
        {
          source: seederTokenX,
          mint: dlmm.lbPair.tokenXMint,
          destination: ownerTokenX,
          authority: operator,
          amount: proveAmount,
          decimals: dlmm.tokenX.mint.data.decimals,
        },
        { programAddress: dlmm.tokenX.owner },
      );
      const proveTransferHookAccounts = await resolveTransferHook(
        dlmm.rpc,
        dlmm.tokenX.mint,
        {
          source: seederTokenX,
          destination: ownerTokenX,
          authority: operator.address,
          recipient: owner,
        },
      );
      sendPositionOwnerTokenProveIxs.push({
        ...transferIx,
        accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
      });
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

    const [positionPda, _bump] = await derivePosition(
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

    const binArrayAccounts = accounts.splice(0, binArrayAccountMetas.length);

    for (let i = 0; i < binArrayAccountMetas.length; i++) {
      const account = binArrayAccounts[i];
      const pubkey = binArrayAccountMetas[i].address;
      const index = binArrayIndexes[i];

      if (!account.exists && !appendedInitBinArrayIx.has(pubkey)) {
        totalBinArraysCount = totalBinArraysCount + 1n;
        totalBinArraysLamports = totalBinArraysLamports + BIN_ARRAY_FEE_BN;

        instructions.push(
          getInitializeBinArrayInstruction(
            {
              lbPair: dlmm.pubkey,
              binArray: pubkey,
              funder: payer,
              index,
            },
            { programAddress: dlmm.programAddress },
          ),
        );
        appendedInitBinArrayIx.add(pubkey);
      }
    }

    const positionAccount = accounts.pop();
    if (!positionAccount.exists) {
      totalPositionCount = totalPositionCount + 1n;
      totalPositionLamports = totalPositionLamports + POSITION_FEE_BN;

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
            eventAuthority,
            program: dlmm.programAddress,
            lowerBinId,
            width: Number(DEFAULT_BIN_PER_POSITION),
            feeOwner,
            lockReleasePoint,
          },
          { programAddress: dlmm.programAddress },
        ),
      );
    }

    // Initialize bin arrays and initialize position account in 1 tx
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
      let overflowDefaultBinArrayBitmap = false;
      for (const binArrayIndex of binArrayIndexes) {
        if (isOverflowDefaultBinArrayBitmap(binArrayIndex)) {
          if (!dlmm.binArrayBitmapExtension && !appendedInitBinArrayBitmap) {
            initializeBinArraysAndPositionIxs.push([
              getInitializeBinArrayBitmapExtensionInstruction(
                {
                  binArrayBitmapExtension,
                  funder: payer,
                  lbPair: dlmm.pubkey,
                },
                { programAddress: dlmm.programAddress },
              ),
            ]);

            appendedInitBinArrayBitmap = true;
            binArrayBitmapLamports =
              binArrayBitmapLamports + BIN_ARRAY_BITMAP_FEE_BN;
          }

          overflowDefaultBinArrayBitmap = true;
        }
      }

      const cappedUpperBinId = Math.min(upperBinId, maxBinId - 1);

      const bins: CompressedBinDepositAmounts = [];

      for (let i = lowerBinId; i <= cappedUpperBinId; i++) {
        const amount = compressedBinDepositAmount.get(i);
        if (amount !== 0n) {
          bins.push({
            binId: i,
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
              binArrayBitmapExtension: overflowDefaultBinArrayBitmap
                ? binArrayBitmapExtension
                : null,
              userToken: seederTokenX,
              reserve: dlmm.lbPair.reserveX,
              tokenMint: dlmm.lbPair.tokenXMint,
              sender: operator,
              tokenProgram: dlmm.tokenX.owner,
              eventAuthority,
              program: dlmm.programAddress,
              liquidityParameter: {
                bins,
                decompressMultiplier,
                maxAmount: U64_MAX,
              },
              remainingAccountsInfo: {
                slices,
              },
            },
            { programAddress: dlmm.programAddress },
          );

        instructions.push({
          ...addLiquidityOneSidePreciseIx,
          accounts: [
            ...addLiquidityOneSidePreciseIx.accounts,
            ...transferHookAccountMetas,
            ...(await getBinArrayAccountMetasCoverage(
              bins[0].binId,
              bins[bins.length - 1].binId,
              dlmm.pubkey,
              dlmm.programAddress,
            )),
          ],
        });
      }

      // Last position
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

        const finalLossIncludesTransferFee = calculateTransferFeeIncludedAmount(
          finalLoss,
          dlmm.tokenX.mint,
          dlmm.clock.epoch,
        ).amount;

        const { slices, accounts: transferHookAccounts } =
          await dlmm.getTransferHookAccounts(
            operator.address,
            "toPool",
            "toPool",
          );
        const addLiquidityIx = getAddLiquidity2Instruction(
          {
            position: positionPda,
            lbPair: dlmm.pubkey,
            binArrayBitmapExtension: overflowDefaultBinArrayBitmap
              ? binArrayBitmapExtension
              : null,
            userTokenX: seederTokenX,
            userTokenY: seederTokenY,
            reserveX: dlmm.lbPair.reserveX,
            reserveY: dlmm.lbPair.reserveY,
            tokenXMint: dlmm.lbPair.tokenXMint,
            tokenYMint: dlmm.lbPair.tokenYMint,
            tokenXProgram: dlmm.tokenX.owner,
            tokenYProgram: dlmm.tokenY.owner,
            sender: operator,
            eventAuthority,
            program: dlmm.programAddress,
            liquidityParameter: {
              amountX: finalLossIncludesTransferFee,
              amountY: 0n,
              binLiquidityDist: [
                {
                  binId: cappedUpperBinId,
                  distributionX: BASIS_POINT_MAX,
                  distributionY: BASIS_POINT_MAX,
                },
              ],
            },
            remainingAccountsInfo: {
              slices,
            },
          },
          { programAddress: dlmm.programAddress },
        );

        instructions.push({
          ...addLiquidityIx,
          accounts: [
            ...addLiquidityIx.accounts,
            ...transferHookAccounts,
            ...(await getBinArrayAccountMetasCoverage(
              cappedUpperBinId,
              cappedUpperBinId,
              dlmm.pubkey,
              dlmm.programAddress,
            )),
          ],
        });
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
    costBreakdown: {
      tokenOwnerProveAssociatedTokenAccountLamports,
      totalBinArraysCount,
      totalBinArraysLamports,
      totalPositionCount,
      totalPositionLamports,
      binArrayBitmapLamports,
    },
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
  let tokenOwnerProveAssociatedTokenAccountLamports = 0n;
  let totalPositionCount = 0n;
  let totalPositionLamports = 0n;
  let totalBinArraysCount = 0n;
  let totalBinArraysLamports = 0n;
  let binArrayBitmapLamports = 0n;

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

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];

  const [
    { ataPubKey: userTokenX, ix: createPayerTokenXIx },
    { ataPubKey: userTokenY, ix: createPayerTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      operator.address,
      dlmm.tokenX.owner,
      payer,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      operator.address,
      dlmm.tokenY.owner,
      payer,
    ),
  ]);

  // create userTokenX and userTokenY accounts
  createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
  createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

  let [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );

  const [binArrayAccount, positionAccount, bitmapExtensionAccount] =
    await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArrayKey,
      positionPda,
      binArrayBitmapExtension,
    ]);

  if (isOverflowDefaultBinArrayBitmap(binArrayIndex)) {
    if (!bitmapExtensionAccount.exists) {
      preInstructions.push(
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension,
            funder: payer,
            lbPair: dlmm.pubkey,
          },
          { programAddress: dlmm.programAddress },
        ),
      );

      binArrayBitmapLamports = binArrayBitmapLamports + BIN_ARRAY_BITMAP_FEE_BN;
    }
  } else {
    binArrayBitmapExtension = null;
  }

  const [operatorTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner: operator.address,
    tokenProgram: dlmm.tokenX.owner,
  });
  const [positionOwnerTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner: positionOwner,
    tokenProgram: dlmm.tokenX.owner,
  });

  if (shouldSeedPositionOwner) {
    const proveTransferHookAccounts = await resolveTransferHook(
      dlmm.rpc,
      dlmm.tokenX.mint,
      {
        source: operatorTokenX,
        destination: positionOwnerTokenX,
        authority: operator.address,
        recipient: positionOwner,
      },
    );
    const [positionOwnerTokenXAccount] = await chunkedGetMultipleAccountInfos(
      dlmm.rpc,
      [positionOwnerTokenX],
    );

    const proveAmount = calculateTransferFeeIncludedAmount(
      1n,
      dlmm.tokenX.mint,
      dlmm.clock.epoch,
    ).amount;

    if (positionOwnerTokenXAccount.exists) {
      const account = decodeToken(positionOwnerTokenXAccount).data;

      if (account.amount == BigInt(0)) {
        // send 1 lamport to position owner token X to prove ownership
        const transferIx = getTransferCheckedInstruction(
          {
            source: operatorTokenX,
            mint: dlmm.lbPair.tokenXMint,
            destination: positionOwnerTokenX,
            authority: operator,
            amount: proveAmount,
            decimals: dlmm.tokenX.mint.data.decimals,
          },
          { programAddress: dlmm.tokenX.owner },
        );
        preInstructions.push({
          ...transferIx,
          accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
        });
      }
    } else {
      const createPositionOwnerTokenXIx =
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: positionOwnerTokenX,
          owner: positionOwner,
          mint: dlmm.lbPair.tokenXMint,
          tokenProgram: dlmm.tokenX.owner,
        });
      preInstructions.push(createPositionOwnerTokenXIx);

      // send 1 lamport to position owner token X to prove ownership
      const transferIx = getTransferCheckedInstruction(
        {
          source: operatorTokenX,
          mint: dlmm.lbPair.tokenXMint,
          destination: positionOwnerTokenX,
          authority: operator,
          amount: proveAmount,
          decimals: dlmm.tokenX.mint.data.decimals,
        },
        { programAddress: dlmm.tokenX.owner },
      );
      preInstructions.push({
        ...transferIx,
        accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
      });

      tokenOwnerProveAssociatedTokenAccountLamports =
        tokenOwnerProveAssociatedTokenAccountLamports + TOKEN_ACCOUNT_FEE_BN;
    }
  }

  if (!binArrayAccount.exists) {
    preInstructions.push(
      getInitializeBinArrayInstruction(
        {
          binArray: binArrayKey,
          funder: payer,
          lbPair: dlmm.pubkey,
          index: binArrayIndex,
        },
        { programAddress: dlmm.programAddress },
      ),
    );

    totalBinArraysCount = totalBinArraysCount + 1n;
    totalBinArraysLamports = totalBinArraysLamports + BIN_ARRAY_FEE_BN;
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
          operatorTokenX,
          ownerTokenX: positionOwnerTokenX,
          eventAuthority,
          program: dlmm.programAddress,
          lowerBinId: binId,
          width: 1,
          feeOwner,
          lockReleasePoint,
        },
        { programAddress: dlmm.programAddress },
      ),
    );

    totalPositionCount = totalPositionCount + 1n;
    totalPositionLamports = totalPositionLamports + POSITION_FEE_BN;
  }

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(operator.address, "toPool", "toPool");

  const binLiquidityDist: BinLiquidityDistribution = {
    binId,
    distributionX: BASIS_POINT_MAX,
    distributionY: BASIS_POINT_MAX,
  };

  const seedAmountIncludeTransferFee = calculateTransferFeeIncludedAmount(
    seedAmount,
    dlmm.tokenX.mint,
    dlmm.clock.epoch,
  ).amount;

  const addLiquidityParams: LiquidityParameter = {
    amountX: seedAmountIncludeTransferFee,
    amountY: 0n,
    binLiquidityDist: [binLiquidityDist],
  };

  const addLiquidityIx = getAddLiquidity2Instruction(
    {
      position: positionPda,
      lbPair: dlmm.pubkey,
      binArrayBitmapExtension,
      userTokenX,
      userTokenY,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenXMint: dlmm.lbPair.tokenXMint,
      tokenYMint: dlmm.lbPair.tokenYMint,
      sender: operator,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      eventAuthority,
      program: dlmm.programAddress,
      liquidityParameter: addLiquidityParams,
      remainingAccountsInfo: {
        slices,
      },
    },
    { programAddress: dlmm.programAddress },
  );

  const depositLiquidityIx = {
    ...addLiquidityIx,
    accounts: [
      ...addLiquidityIx.accounts,
      ...transferHookAccounts,
      {
        address: binArrayKey,
        role: AccountRole.WRITABLE,
      },
    ],
  };

  const instructions = [...preInstructions, depositLiquidityIx];
  return {
    instructions,
    costBreakdown: {
      tokenOwnerProveAssociatedTokenAccountLamports,
      totalBinArraysCount,
      totalBinArraysLamports,
      totalPositionCount,
      totalPositionLamports,
      binArrayBitmapLamports,
    },
  };
}
