// Acquire synchronously, before any health/disk awaits. The persisted running
// record takes over after creation; a failed creation must release this gate.
export function createAdmissionGate() {
  let busy=false;
  return async function admit(operation) {
    if(busy) throw Object.assign(new Error('已有任务正在创建，请稍后再试。'),{statusCode:409});
    busy=true;
    try {return await operation();}
    finally {busy=false;}
  };
}
