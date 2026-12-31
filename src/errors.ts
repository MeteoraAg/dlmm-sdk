import IDL from "./idl/dlmm.json";
import { isLbClmmError } from "./generated";

type TransactionMessageLike = Parameters<typeof isLbClmmError>[1];

type Codes = (typeof IDL.errors)[number]["code"];

export class DLMMError extends Error {
  public errorCode: number;
  public errorName: string;
  public errorMessage: string;

  constructor(code: Codes);
  constructor(error: object, transactionMessage: TransactionMessageLike);
  constructor(
    error: object | Codes,
    transactionMessage?: TransactionMessageLike,
  ) {
    let code: object | number | undefined;
    if (!(error instanceof Error)) {
      code = error;
    } else if (transactionMessage && isLbClmmError(error, transactionMessage)) {
      code = error.context.code;
    }

    const idlError = IDL.errors.find((err) => err.code === code);
    const errorMessage = idlError?.msg ?? "Something went wrong";
    super(errorMessage);

    this.errorCode = idlError?.code ?? 0;
    this.errorName = idlError?.name ?? "Something went wrong";
    this.errorMessage = errorMessage;
  }
}

type ErrorName =
  | "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY"
  | "SWAP_QUOTE_ZERO_OUTPUT"
  | "INVALID_MAX_EXTRA_BIN_ARRAYS";

export class DlmmSdkError extends Error {
  name: ErrorName;
  message: string;

  constructor(name: ErrorName, message: string) {
    super();
    this.name = name;
    this.message = message;
  }
}
