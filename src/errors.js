export class MigrateError extends Error {
  constructor(message, details) {
    super(message);
    this.name = this.constructor.name;
    if (details !== undefined) this.details = details;
  }
}

/** Config problems: missing file, bad nickname, missing credentials. */
export class ConfigError extends MigrateError {}

/** The API or network failed. */
export class ApiError extends MigrateError {}

/** The API answered, but with userErrors. */
export class UserErrorsError extends MigrateError {
  constructor(userErrors, where) {
    const text = userErrors
      .map((e) => (e.field && e.field.length ? `${e.field.join('.')}: ${e.message}` : e.message))
      .join('; ');
    super(`Shopify rejected the request${where ? ` (${where})` : ''}: ${text}`);
    this.userErrors = userErrors;
  }
}

/** A safety rule stopped the action. Nothing was sent. */
export class SafetyError extends MigrateError {}
