import type { ApiErrorDto } from "../../../../packages/contracts/src/requests.ts";
import type { ErrorCorrelation } from "./request-trace";

const fieldLabels: Record<string, string> = {
  title: "Тема",
  description: "Описание",
  name: "Название",
  unitId: "Помещение",
  propertyId: "Объект",
  leaseId: "Договор",
  accountId: "Лицевой счёт",
  meterId: "Прибор",
  periodId: "Период",
  value: "Показание",
  email: "Электронная почта",
  phone: "Телефон",
  password: "Пароль",
  code: "Код подтверждения",
  category: "Категория",
  priority: "Приоритет",
  content: "Комментарий",
  fileName: "Имя файла",
};

export function validationMessage(fields: ApiErrorDto["fields"]) {
  return fields
    ?.map((field) => {
      const key = field.path?.split(/[.\[]/, 1)[0];
      const label = key && fieldLabels[key];
      return label ? `${label}: ${field.message}` : field.message;
    })
    .join("; ");
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: ApiErrorDto["fields"];
  readonly requestId?: string;
  readonly traceId?: string;
  constructor(
    message: string,
    status: number,
    code: string,
    fields: ApiErrorDto["fields"] = [],
    cause?: unknown,
    correlation: ErrorCorrelation = {},
  ) {
    const reference = correlation.requestId ?? correlation.traceId;
    super(
      reference ? `${message}\nКод обращения: ${reference}` : message,
      cause === undefined ? undefined : { cause },
    );
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.requestId = correlation.requestId;
    this.traceId = correlation.traceId;
  }
}

export function withErrorCorrelation(error: unknown, traceId: string) {
  return error instanceof ApiError && !error.requestId && !error.traceId
    ? new ApiError(
        error.message,
        error.status,
        error.code,
        error.fields,
        error,
        { traceId },
      )
    : error;
}

export class RequestCancelledError extends Error {
  constructor(cause?: unknown) {
    super("Request cancelled", cause === undefined ? undefined : { cause });
    this.name = "AbortError";
  }
}

export function isRequestCancelled(error: unknown, signal?: AbortSignal) {
  if (
    errorName(error) === "TimeoutError" ||
    errorName(signal?.reason) === "TimeoutError"
  )
    return false;
  return signal?.aborted === true || errorName(error) === "AbortError";
}

function errorName(error: unknown) {
  return typeof error === "object" && error !== null && "name" in error
    ? error.name
    : undefined;
}

// A read that could not reach the server. While the app knows it is offline,
// the one «Нет связи» notice explains it and this message stays hidden.
export const READ_OFFLINE_MESSAGE =
  "Не удалось загрузить данные: нет связи с сервером. Повторите, когда связь появится.";

export function normalizeRequestError(error: unknown, signal?: AbortSignal) {
  if (error instanceof ApiError) return error;
  if (isRequestCancelled(error, signal))
    return new RequestCancelledError(error);
  if (errorName(error) === "TimeoutError")
    return new ApiError(
      "Сервер не ответил вовремя. Повторите попытку.",
      0,
      "REQUEST_TIMEOUT",
      [],
      error,
    );
  if (error instanceof TypeError || errorName(error) === "NetworkError")
    return new ApiError(
      "Не удалось связаться с сервером. Проверьте соединение и повторите попытку.",
      0,
      "NETWORK_ERROR",
      [],
      error,
    );
  return error;
}

// A cancelled refresh has no result to apply and is not an action failure.
export async function completeActiveRead(read: () => Promise<void>) {
  try {
    await read();
  } catch (error) {
    if (!isRequestCancelled(error)) throw error;
  }
}

// Rate limits, timeouts, lost connections and server restarts say nothing
// about the session itself. Restoring a session retries them instead of
// sending the person back to the sign-in screen.
export function isTransientFailure(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return (
    typeof status === "number" &&
    (status === 0 || status === 408 || status === 429 || status >= 500)
  );
}

export async function retryTransient<T>(
  run: () => Promise<T>,
  {
    delays = [2000, 5000, 10000],
    stopped = () => false,
  }: { delays?: number[]; stopped?: () => boolean } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= delays.length || !isTransientFailure(error) || stopped())
        throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      if (stopped()) throw error;
    }
  }
}
