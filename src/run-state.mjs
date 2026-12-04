// Do not publish a terminal result before its downloadable evidence exists.
export function publicRunRecord(record) {
  if(record.finalized===false&&['passed','failed','blocked'].includes(record.status)) return {...record,status:'running',reportUrl:null,jsonReportUrl:null};
  return record;
}
