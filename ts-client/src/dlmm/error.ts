import IDL from "./idl/idl.json";
import { isLbClmmError } from "../generated/errors/lbClmm";

type TransactionMessageLike = Parameters<typeof isLbClmmError>[1];

type Codes = (typeof IDL.errors)[number]["code"];

// ProgramError error parser
export class DLMMError extends Error {
  public errorCode: number;
  public errorName: string;
  public errorMessage: string;

  constructor(code: Codes);
  constructor(error: object, transactionMessage: TransactionMessageLike);
  constructor(
    error: object | Codes,
    transactionMessage?: TransactionMessageLike
  ) {
    let _errorCode = 0;
    let _errorName = "Something went wrong";
    let _errorMessage = "Something went wrong";

    if (error instanceof Error) {
      if (transactionMessage && isLbClmmError(error, transactionMessage)) {
        const idlError = IDL.errors.find(
          (err) => err.code === error.context.code
        );

        if (idlError) {
          _errorCode = idlError.code;
          _errorName = idlError.name;
          _errorMessage = idlError.msg;
        }
      }
    } else {
      const idlError = IDL.errors.find((err) => err.code === error);

      if (idlError) {
        _errorCode = idlError.code;
        _errorName = idlError.name;
        _errorMessage = idlError.msg;
      }
    }

    super(_errorMessage);

    this.errorCode = _errorCode;
    this.errorName = _errorName;
    this.errorMessage = _errorMessage;
  }
}

// SDK error
type ErrorName =
  | "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY"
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
