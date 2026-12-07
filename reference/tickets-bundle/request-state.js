export function createRequestState() {
  let latest;

  return {
    begin(status) {
      latest = { status };
      return latest;
    },
    isCurrent(request) {
      return request === latest;
    },
  };
}
