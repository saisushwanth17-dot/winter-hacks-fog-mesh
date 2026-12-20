"use strict";

class AppError extends Error {
  constructor(code, statusCode, message, publicMessage = null) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.publicMessage = publicMessage || message;
  }

  toHttpBody() {
    return {
      error: this.publicMessage,
      code: this.code,
    };
  }
}

class ValidationError extends AppError {
  constructor(message, code = "VALIDATION_ERROR") {
    super(code, 400, message, message);
  }
}

class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized", code = "UNAUTHORIZED") {
    super(code, 401, message, message);
  }
}

class ForbiddenError extends AppError {
  constructor(message = "Forbidden", code = "FORBIDDEN") {
    super(code, 403, message, message);
  }
}

class NotFoundError extends AppError {
  constructor(message = "Subscription not found", code = "NOT_FOUND") {
    super(code, 404, message, message);
  }
}

class ConflictError extends AppError {
  constructor(message = "Resource conflict", code = "CONFLICT") {
    super(code, 409, message, message);
  }
}

class RateLimitError extends AppError {
  constructor(message = "Rate limit exceeded", code = "RATE_LIMITED") {
    super(code, 429, message, message);
  }
}

class ServiceUnavailableError extends AppError {
  constructor(message = "Notifications are currently disabled", code = "SERVICE_UNAVAILABLE") {
    super(code, 503, message, message);
  }
}

class ConfigurationError extends AppError {
  constructor(message = "Notification configuration error", code = "CONFIGURATION_ERROR") {
    super(code, 500, message, "Internal server error");
  }
}

module.exports = {
  AppError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  ServiceUnavailableError,
  ConfigurationError,
};
