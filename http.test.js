const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {test}=require('node:test');
const {body}=require('./lib/http.js');

test('JSON сохраняет кириллицу, когда граница чанка проходит внутри символа UTF-8',async()=>{
  const expected={name:'Испытания безопасности и пусконаладочные работы'};
  const encoded=Buffer.from(JSON.stringify(expected),'utf8');
  const first=encoded.indexOf(Buffer.from('ти','utf8'))+1;
  const second=encoded.indexOf(Buffer.from('с','utf8'),first)+1;
  assert.ok(first>1&&second>first,'обе границы должны попадать внутрь кириллических символов');
  const req=Readable.from([encoded.subarray(0,first),encoded.subarray(first,second),encoded.subarray(second)]);
  assert.deepEqual(await body(req),expected);
});
