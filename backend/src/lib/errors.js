export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

export function badRequest(message, details) {
  return new HttpError(400, message, details);
}

export function unauthorized(message = 'Authentication required.') {
  return new HttpError(401, message);
}

export function forbidden(message = 'You do not have access to this resource.') {
  return new HttpError(403, message);
}

export function notFound(message = 'Resource not found.') {
  return new HttpError(404, message);
}

export function conflict(message, details) {
  return new HttpError(409, message, details);
}

export function tooManyRequests(message, details) {
  return new HttpError(429, message, details);
}

export function asyncHandler(handler) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'not_found',
      message: `No route matches ${req.method} ${req.originalUrl}.`,
    },
  });
}

// Express identifies error middleware by arity, so `next` must remain declared.
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  if (error instanceof HttpError) {
    return res.status(error.status).json({
      error: {
        code: error.code || httpCode(error.status),
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    });
  }

  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: { code: 'invalid_json', message: 'Request body must be valid JSON.' },
    });
  }

  console.error('[http] Unhandled error:', error);
  return res.status(500).json({
    error: { code: 'internal_error', message: 'An unexpected server error occurred.' },
  });
}

function httpCode(status) {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 429:
      return 'rate_limited';
    default:
      return 'error';
  }
}
