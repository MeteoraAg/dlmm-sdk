import {
  getBase58Decoder,
  getBase64Encoder,
  type Address,
  type Base58EncodedBytes,
  type KeyPairSigner,
  type Rpc,
  type SolanaRpcApi,
  type TransactionSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import type { LiteSVM } from "litesvm";
import { LbPosition, PositionData } from "../src/types";
import { DLMM } from "../src/dlmm";
import { RebalancePosition } from "../src/helpers";
import babar from "babar";
import Decimal from "decimal.js";
import { deriveOperator, getBinArrayLowerUpperBinId } from "../src/helpers";
import { getPriceOfBinByBinId } from "../src/math";
import { binArrayLbPairFilter } from "../src/helpers/accountFilters";
import {
  BIN_ARRAY_DISCRIMINATOR,
  fetchPositionV2,
  getBinArrayDecoder,
  getCreateOperatorAccountInstruction,
} from "../src/generated";
import { sendTransaction } from "./helpers";

export function assertAmountWithPrecision(
  actualAmount: number,
  expectedAmount: number,
  precisionPercent: number,
) {
  if (expectedAmount == 0 && actualAmount == 0) {
    return;
  }
  let maxAmount, minAmount;
  if (expectedAmount > actualAmount) {
    maxAmount = expectedAmount;
    minAmount = actualAmount;
  } else {
    maxAmount = actualAmount;
    minAmount = expectedAmount;
  }
  let diff = ((maxAmount - minAmount) * 100) / maxAmount;
  expect(diff).toBeLessThan(precisionPercent);
}

export async function assertPosition({
  lbClmm,
  positionPubkey,
  userPublicKey,
  xAmount,
  yAmount,
}: {
  lbClmm: DLMM;
  positionPubkey: Address;
  userPublicKey: Address;
  xAmount: bigint;
  yAmount: bigint;
}) {
  const positionState = (await fetchPositionV2(lbClmm.rpc, positionPubkey))
    .data;

  const { userPositions } =
    await lbClmm.getPositionsByUserAndLbPair(userPublicKey);

  expect(userPositions.length).toBeGreaterThan(0);
  const position = userPositions.find((ps) => ps.publicKey === positionPubkey);
  expect(position).not.toBeUndefined();
  expect(position.positionData.positionBinData.length).toBe(
    positionState.upperBinId - positionState.lowerBinId + 1,
  );
  expect(position.positionData.positionBinData[0].binId).toBe(
    positionState.lowerBinId,
  );
  expect(
    position.positionData.positionBinData[
      position.positionData.positionBinData.length - 1
    ].binId,
  ).toBe(positionState.upperBinId);
  expect(+position.positionData.totalXAmount).toBeLessThan(Number(xAmount));
  assertAmountWithPrecision(
    +position.positionData.totalXAmount,
    Number(xAmount),
    5,
  );
  expect(+position.positionData.totalYAmount).toBeLessThan(Number(yAmount));
  assertAmountWithPrecision(
    +position.positionData.totalYAmount,
    Number(yAmount),
    5,
  );

  return { bins: position.positionData.positionBinData };
}

export function assertEqRebalanceSimulationWithActualResult(
  rebalancePosition: RebalancePosition,
  position: LbPosition,
) {
  const [simulatedAmountX, simulatedAmountY] = rebalancePosition.totalAmounts();

  expect(position.positionData.totalXAmount.toString()).toBe(
    simulatedAmountX.toString(),
  );

  expect(position.positionData.totalYAmount.toString()).toBe(
    simulatedAmountY.toString(),
  );

  expect(position.positionData.lowerBinId).toBe(rebalancePosition.lowerBinId);

  expect(position.positionData.upperBinId).toBe(rebalancePosition.upperBinId);

  expect(rebalancePosition.rebalancePositionBinData.length).toBe(
    position.positionData.positionBinData.length,
  );

  for (let i = 0; i < position.positionData.positionBinData.length; i++) {
    const simBinData = rebalancePosition.rebalancePositionBinData[i];
    const binData = position.positionData.positionBinData[i];

    expect(simBinData.binId).toBe(binData.binId);
    expect(simBinData.amountX.toString()).toBe(binData.positionXAmount);
    expect(simBinData.amountY.toString()).toBe(binData.positionYAmount);

    expect(simBinData.claimableFeeXAmount.toString()).toBe(
      binData.positionFeeXAmount,
    );
    expect(simBinData.claimableFeeYAmount.toString()).toBe(
      binData.positionFeeYAmount,
    );
    expect(simBinData.claimableRewardAmount[0].toString()).toBe(
      binData.positionRewardAmount[0],
    );
    expect(simBinData.claimableRewardAmount[1].toString()).toBe(
      binData.positionRewardAmount[1],
    );
  }
}

export async function swap(
  svm: LiteSVM,
  swapForY: boolean,
  inAmount: bigint,
  dlmm: DLMM,
  keypair: TransactionSigner,
) {
  await dlmm.refetchStates();
  const inToken = swapForY ? dlmm.lbPair.tokenXMint : dlmm.lbPair.tokenYMint;
  const outToken = swapForY ? dlmm.lbPair.tokenYMint : dlmm.lbPair.tokenXMint;
  const binArrays = await dlmm.getBinArrayForSwap(swapForY);
  const { consumedInAmount } = await dlmm.swapQuote(
    inAmount,
    swapForY,
    0,
    binArrays,
    true,
  );
  const swapTx = await dlmm.swap({
    lbPair: dlmm.pubkey,
    inToken,
    outToken,
    inAmount: consumedInAmount,
    minOutAmount: 0n,
    binArraysPubkey: binArrays.map((binArray) => binArray.publicKey),
    user: keypair,
  });
  await sendTransaction(svm, swapTx.instructions, keypair);
}

export function logPositionLiquidities(parsedPosition: PositionData) {
  const { positionBinData } = parsedPosition;
  const liquidities = [];
  for (const data of positionBinData) {
    if (new Decimal(data.binLiquidity).isZero()) {
      liquidities.push([data.binId, 0]);
      continue;
    }
    const liquidityX = new Decimal(data.positionXAmount).mul(
      new Decimal(data.price),
    );
    const liquidityY = new Decimal(data.positionYAmount);
    const liquidity = liquidityX.add(liquidityY);
    liquidities.push([data.binId, liquidity.toNumber()]);
  }
  console.log(babar(liquidities));
}

export function assertionWithTolerance(
  actual: bigint,
  expected: bigint,
  tolerance: bigint,
) {
  try {
    const diff = actual - expected;
    expect((diff < 0n ? -diff : diff) <= tolerance).toBeTruthy();
  } catch (originalError) {
    const e = `E: ${originalError}. Assertion failed, actual: ${actual.toString()}, expected: ${expected.toString()}, tolerance: ${tolerance.toString()}`;
    throw new Error(e);
  }
}

export function assertionWithPercentageTolerance(
  actual: bigint,
  expected: bigint,
  tolerancePercentage: number,
) {
  const diff = actual - expected;
  const tolerance = ((diff < 0n ? -diff : diff) * 100n) / actual;
  try {
    expect(tolerance < tolerancePercentage).toBeTruthy();
  } catch (originalError) {
    const e = `E: ${originalError}. Assertion failed, actual: ${actual.toString()}, expected: ${expected.toString()}, tolerance percentage: ${tolerancePercentage}`;
    throw new Error(e);
  }
}

export async function logLbPairLiquidities(
  lbPair: Address,
  binStep: number,
  rpc: Rpc<SolanaRpcApi>,
  programAddress: Address,
) {
  const binArrays = (
    await rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: getBase58Decoder().decode(
                BIN_ARRAY_DISCRIMINATOR,
              ) as Base58EncodedBytes,
              encoding: "base58",
            },
          },
          binArrayLbPairFilter(lbPair),
        ],
      })
      .send()
  ).map(({ account }) =>
    getBinArrayDecoder().decode(getBase64Encoder().encode(account.data[0])),
  );

  binArrays.sort((a, b) =>
    a.index < b.index ? -1 : a.index > b.index ? 1 : 0,
  );

  const liquidities = [];
  for (const binArray of binArrays) {
    const [minBinId] = getBinArrayLowerUpperBinId(binArray.index);

    for (const [idx, bin] of binArray.bins.entries()) {
      const binId = Number(minBinId) + idx;

      if (bin.liquiditySupply === 0n) {
        liquidities.push([binId, 0]);
        continue;
      }
      const liquidityX = new Decimal(bin.amountX.toString()).mul(
        getPriceOfBinByBinId(binId, binStep),
      );
      const liquidityY = new Decimal(bin.amountY.toString());
      const liquidity = liquidityX.add(liquidityY);
      liquidities.push([binId, liquidity.toNumber()]);
    }
  }

  console.log(babar(liquidities));
}

export enum OperatorPermission {
  InitializePresetParameter,
  ClosePresetParameter,
  SetPairStatus,
  UpdateFeeParameters,
  SetActivationPoint,
  InitializePermissionedPool,
  InitializeTokenBadge,
  CloseTokenBadge,
  InitializeReward,
  UpdateRewardFunder,
  UpdateRewardDuration,
  ResetTombstoneFields,
  ClaimProtocolFee,
  ZapProtocolFee,
}

export function encodeOperatorPermissions(
  permissions: OperatorPermission[],
): bigint {
  return permissions.reduce((acc, perm) => {
    return acc | (1n << BigInt(perm));
  }, 0n);
}

export async function createWhitelistOperator(
  svm: LiteSVM,
  admin: KeyPairSigner,
  whitelistOperator: Address,
  permissions: OperatorPermission[],
  programAddress: Address,
) {
  const encodedPermissions = encodeOperatorPermissions(permissions);

  const operatorPda = await deriveOperator(whitelistOperator, programAddress);

  const operatorAccount = svm.getAccount(operatorPda);
  if (operatorAccount.exists) {
    return operatorPda;
  }

  const createWhitelistOperatorIx = getCreateOperatorAccountInstruction(
    {
      signer: admin,
      payer: admin,
      operator: operatorPda,
      whitelistedSigner: whitelistOperator,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
      permission: encodedPermissions,
    },
    { programAddress },
  );

  await sendTransaction(svm, [createWhitelistOperatorIx], admin);

  return operatorPda;
}
