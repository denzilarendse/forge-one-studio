import assert from 'node:assert/strict';
import { generateTarget, toOpenApi } from './generators.mjs';

const spec={name:'Test API',version:'1.0.0',baseUrl:'https://api.example.com',endpoints:[{method:'GET',path:'/items',operationId:'listItems'},{method:'POST',path:'/items',operationId:'createItem'}]};
const openapi=toOpenApi(spec);
assert.equal(openapi.openapi,'3.1.0');
assert.equal(openapi.paths['/items'].get.operationId,'listItems');
for(const target of ['openapi','sdk-javascript','sdk-typescript','sdk-python','sdk-kotlin','sdk-dart','sdk-swift','server-fastapi','server-express','server-supabase-edge']){
  const files=generateTarget(spec,target);
  assert.ok(Object.keys(files).length>0,`${target} returned files`);
  assert.ok(Object.values(files).every(v=>typeof v==='string'&&v.length>0),`${target} returned content`);
}
console.log('PASS generator targets');
