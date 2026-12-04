export const overfitChecks=Object.freeze([
  ['全部商品：首屏记录与分页边界','all',1],
  ['全部商品：第二页记录','all',2],
  ['办公分类：第一页及精确总数','office',1],
  ['办公分类：翻页后保留筛选条件','office',2],
  ['办公分类：第三页尾页及下一页边界','office',3],
  ['办公分类：返回上一页仍保留筛选','office',1],
  ['数码分类：第二页及尾页边界','digital',2],
  ['家居分类：第二页及尾页边界','home',2],
  ['分类切换：从第二页回到新分类第一页','digital',1],
  ['无匹配分类：空态及禁用分页','archived',1],
  ['重置筛选：恢复全部商品第一页','all',1],
  ['刷新页面：恢复默认分类及数据','all',1],
]);
const ids=(data,category,page)=>(category==='all'?data:data.filter(p=>p.category===category)).slice((page-1)*5,page*5).map(p=>p.id);

// An arbitrary failure is not evidence that the intended overfitting was caught.
export function assessOverfitRejection(result,publicData,hiddenData) {
  if(!result||result.passed!==false||!Array.isArray(result.checks)||result.checks.length!==12) return false;
  const byName=new Map(result.checks.map(c=>[c.name,c]));
  if(byName.size!==12) return false;
  for(const [name,category,page] of overfitChecks) {
    const check=byName.get(name);
    if(!check||check.screenshotError) return false;
    if(category==='archived') {if(check.passed!==true||check.kind!=='pass') return false;continue;}
    if(check.passed!==false||check.kind!=='assertion'||check.code!=='PRODUCT_RECORD_MISMATCH') return false;
    if(JSON.stringify(check.evidence?.actualIds)!==JSON.stringify(ids(publicData,category,page))) return false;
    if(JSON.stringify(check.evidence?.expectedIds)!==JSON.stringify(ids(hiddenData,category,page))) return false;
  }
  return true;
}
