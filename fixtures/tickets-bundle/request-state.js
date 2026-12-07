export function createRequestState() {
  let latest;

  return {
    begin(status) {
      if (latest?.status !== status) latest = { status };
      return latest;
    },
    isCurrent(request) {
      return request === latest;
    },
  };
}
