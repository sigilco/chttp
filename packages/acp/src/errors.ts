// ACP error classes and codes.

export {
  PARSE_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  INVALID_PARAMS,
  INTERNAL_ERROR,
  AUTH_REQUIRED,
  RESOURCE_NOT_FOUND,
  REQUEST_CANCELLED,
} from "./types.ts";

export class AcpError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "AcpError";
    this.code = code;
  }
}

export class JsonRpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
  }
}
