// Decode once after collecting bounded bytes: UTF-8 characters can cross TCP chunks.
export async function readJsonBody(request, {maxBytes=16384}={}) {
  const chunks=[];
  let size=0;
  for await(const chunk of request) {
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=bytes.length;
    if(size>maxBytes) throw Object.assign(new Error('请求体超过大小限制。'),{statusCode:413});
    chunks.push(bytes);
  }
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size));
    const result=JSON.parse(text||'{}');
    if(!result||typeof result!=='object'||Array.isArray(result)) throw new Error();
    return result;
  } catch {
    // JSON.parse errors may quote user data. Only expose this fixed diagnostic.
    throw Object.assign(new Error('请求体必须是有效的 UTF-8 JSON 对象。'),{statusCode:400});
  }
}
