export class RequestError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

export function check(ok, error, status) {
  if (!ok) throw new RequestError(error, status)
}
