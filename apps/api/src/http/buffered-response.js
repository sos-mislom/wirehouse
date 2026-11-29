// A response must not acknowledge a mutation until PostgreSQL COMMIT succeeds.
// Current routes return complete JSON/files and do not stream response bodies.
export function bufferedResponse(response) {
  let status = 200;
  let headers = {};
  let body;
  let ended = false;
  const setHeader = (name, value) => {
    const previous = Object.keys(headers).find(
      (key) => key.toLowerCase() === name.toLowerCase(),
    );
    if (previous) delete headers[previous];
    headers[name] = value;
  };
  return {
    setHeader,
    getHeader(name) {
      const key = Object.keys(headers).find(
        (key) => key.toLowerCase() === name.toLowerCase(),
      );
      return key ? headers[key] : undefined;
    },
    get statusCode() {
      return status;
    },
    get writableEnded() {
      return ended;
    },
    get headers() {
      return headers;
    },
    get body() {
      return body;
    },
    writeHead(code, fields = {}) {
      status = code;
      for (const [name, value] of Object.entries(fields))
        setHeader(name, value);
    },
    end(value) {
      if (ended) throw new Error("Response already completed");
      body = value;
      ended = true;
    },
    flush() {
      if (!ended) throw new Error("Route did not complete its response");
      response.writeHead(status, headers);
      response.end(body);
    },
  };
}
