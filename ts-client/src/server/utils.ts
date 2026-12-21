import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getU32Encoder,
  isSignerRole,
  isWritableRole,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { LbPosition } from "../dlmm/types";

const COMPUTE_BUDGET_PROGRAM_ADDRESS = address(
  "ComputeBudget111111111111111111111111111111",
);
const MIN_CU_BUFFER = 50_000;
const MAX_CU_BUFFER = 200_000;
const MAX_CU = 1_400_000;

export const fromHex = (hex: string) =>
  hex.startsWith("-") ? -BigInt(`0x${hex.slice(1)}`) : BigInt(`0x${hex}`);

const toBigInt = (value: string | number) =>
  typeof value === "string" ? fromHex(value) : BigInt(value);

export const toU64 = (value: string | number): bigint => {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new Error(`${value} is not a safe integer: send it as a string`);
  }
  return BigInt(value);
};

export const convertToPosition = (rawPosition: any): LbPosition => {
  return {
    ...rawPosition,
    publicKey: address(rawPosition.publicKey),
    positionData: {
      ...rawPosition.positionData,
      lastUpdatedAt: toBigInt(rawPosition.positionData.lastUpdatedAt),
      feeX: toBigInt(rawPosition.positionData.feeX),
      feeY: toBigInt(rawPosition.positionData.feeY),
      rewardOne: toBigInt(rawPosition.positionData.rewardOne),
      rewardTwo: toBigInt(rawPosition.positionData.rewardTwo),
      feeOwner: address(rawPosition.positionData.feeOwner),
      totalClaimedFeeXAmount: toBigInt(
        rawPosition.positionData.totalClaimedFeeXAmount,
      ),
      totalClaimedFeeYAmount: toBigInt(
        rawPosition.positionData.totalClaimedFeeYAmount,
      ),
    },
  };
};

const getSetComputeUnitLimitInstruction = (units: number): Instruction => ({
  programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS,
  data: new Uint8Array([2, ...getU32Encoder().encode(Math.trunc(units))]),
});

const getEstimatedComputeUnitUsageWithBuffer = async (
  rpc: Rpc<SolanaRpcApi>,
  instructions: Instruction[],
  feePayer: Address,
  buffer = 0.1,
) => {
  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({ commitment: "confirmed" })
    .send();

  const testTransaction = pipe(
    createTransactionMessage({ version: 0 }),
    (message) => setTransactionMessageFeePayer(feePayer, message),
    (message) =>
      setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, message),
    (message) =>
      appendTransactionMessageInstructions(
        [getSetComputeUnitLimitInstruction(MAX_CU), ...instructions],
        message,
      ),
    compileTransaction,
  );

  const { value } = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(testTransaction), {
      commitment: "confirmed",
      encoding: "base64",
      replaceRecentBlockhash: true,
      sigVerify: false,
    })
    .send();

  if (value.err) {
    const logs = value.logs?.join("\n  • ") || "No logs available";
    throw new Error(
      `Transaction simulation failed:\n  •${logs}` +
        JSON.stringify(value.err, (_, v) =>
          typeof v === "bigint" ? v.toString() : v,
        ),
    );
  }

  const estimatedComputeUnitUsage = Number(value.unitsConsumed ?? 0);

  let extraComputeUnitBuffer = estimatedComputeUnitUsage * buffer;
  if (extraComputeUnitBuffer > MAX_CU_BUFFER) {
    extraComputeUnitBuffer = MAX_CU_BUFFER;
  } else if (extraComputeUnitBuffer < MIN_CU_BUFFER) {
    extraComputeUnitBuffer = MIN_CU_BUFFER;
  }

  return estimatedComputeUnitUsage + extraComputeUnitBuffer;
};

export const convertToTransaction = async (
  rpc: Rpc<SolanaRpcApi>,
  feePayer: Address,
  instructions: Instruction[],
  computeUnitLimit?: { buffer?: number },
) => {
  if (computeUnitLimit) {
    const units = await getEstimatedComputeUnitUsageWithBuffer(
      rpc,
      instructions,
      feePayer,
      computeUnitLimit.buffer,
    ).catch((error) => {
      console.error("Error::getEstimatedComputeUnitUsageWithBuffer", error);
      return MAX_CU;
    });

    instructions = [getSetComputeUnitLimitInstruction(units), ...instructions];
  }

  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({ commitment: "confirmed" })
    .send();

  return {
    recentBlockhash: latestBlockhash.blockhash,
    feePayer,
    nonceInfo: null,
    instructions: instructions.map((instruction) => ({
      keys: (instruction.accounts ?? []).map((account) => ({
        pubkey: account.address,
        isSigner: isSignerRole(account.role),
        isWritable: isWritableRole(account.role),
      })),
      programId: instruction.programAddress,
      data: [...(instruction.data ?? [])],
    })),
    signers: [],
  };
};
