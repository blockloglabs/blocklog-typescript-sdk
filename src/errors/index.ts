export class BlocklogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlocklogError';
  }
}

export class BlocklogAuthError extends BlocklogError {
  constructor(message: string) {
    super(message);
    this.name = 'BlocklogAuthError';
  }
}

export class BlocklogTransportError extends BlocklogError {
  public status?: number;
  public responseText?: string;

  constructor(message: string, status?: number, responseText?: string) {
    super(message);
    this.name = 'BlocklogTransportError';
    this.status = status;
    this.responseText = responseText;
  }
}

export class AuthorizationError extends BlocklogAuthError {
  constructor(message: string = 'Forbidden') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class NotFoundError extends BlocklogError {
  public status = 404;

  constructor(message: string = 'Resource not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends BlocklogError {
  public status = 409;

  constructor(message: string = 'Conflict') {
    super(message);
    this.name = 'ConflictError';
  }
}

export class ServerError extends BlocklogError {
  public status?: number;

  constructor(message: string = 'Server error', status?: number) {
    super(message);
    this.name = 'ServerError';
    this.status = status;
  }
}

export class BlocklogVerificationError extends BlocklogError {
  constructor(message: string) {
    super(message);
    this.name = 'BlocklogVerificationError';
  }
}

export class BlocklogCommitError extends BlocklogError {
  constructor(message: string) {
    super(message);
    this.name = 'BlocklogCommitError';
  }
}

/** Queued events were not all acknowledged; the unacknowledged ones are still queued. */
export class BlocklogDeliveryError extends BlocklogError {
  public readonly delivered: number;
  public readonly pending: number;
  public readonly cause?: unknown;

  constructor(message: string, options: { delivered: number; pending: number; cause?: unknown }) {
    super(message);
    this.name = 'BlocklogDeliveryError';
    this.delivered = options.delivered;
    this.pending = options.pending;
    this.cause = options.cause;
  }
}

/** The in-memory event queue reached maxQueueSize; the event was not queued. */
export class BlocklogQueueFullError extends BlocklogError {
  constructor(maxQueueSize: number) {
    super(`Blocklog event queue is full (${maxQueueSize} undelivered events); the event was not queued`);
    this.name = 'BlocklogQueueFullError';
  }
}

// Shared error model for API clients
export class ApiError extends BlocklogError {
  public status?: number;
  public code?: string;
  public details?: any;

  constructor(message: string, status?: number, code?: string, details?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class AuthenticationError extends BlocklogAuthError {
  constructor(message: string = 'Authentication failed') {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class RateLimitError extends BlocklogError {
  public retryAfter?: number;

  constructor(message: string = 'Rate limit exceeded', retryAfter?: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

export class ValidationError extends BlocklogError {
  public field?: string;
  public value?: any;

  constructor(message: string, field?: string, value?: any) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.value = value;
  }
}

export class TransportError extends BlocklogTransportError {
  constructor(message: string, status?: number, responseText?: string) {
    super(message, status, responseText);
    this.name = 'TransportError';
  }
}

export function mapHttpError(status: number, message: string, responseText?: string): Error {
  if (status === 400 || status === 422) {
    return new ValidationError(message);
  }
  if (status === 401) {
    return new AuthenticationError(message);
  }
  if (status === 403) {
    return new AuthorizationError(message);
  }
  if (status === 404) {
    return new NotFoundError(message);
  }
  if (status === 409) {
    return new ConflictError(message);
  }
  if (status === 429) {
    return new RateLimitError(message);
  }
  if (status >= 500) {
    return new ServerError(message, status);
  }
  return new TransportError(message, status, responseText);
}
