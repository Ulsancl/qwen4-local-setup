'use strict';
// Only load the measured Windows/x64 build beside this file. The caller retains the JS path.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const pinned='3eedfa573135bc93a4e4aebc411a081dfdbffee4c9be5efb94bd9e591b7dd390';
let cached;
function current(){
 if(cached!==undefined)return cached;
 cached=null;
 if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.napi)<8)return null;
 try{
  const target=path.join(__dirname,'q4text.node');
  const meta=fs.lstatSync(target);
  if(!meta.isFile()||meta.isSymbolicLink()||meta.nlink!==1||meta.size>512*1024)return null;
  if(crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==pinned)return null;
  const native=require(target);
  if(native.available&&native.cost('a한🌍Z')===8&&native.order(new Uint16Array([3,8,3]))?.join()==='1,0,2'
    &&native.score('ABC\nXYZ',['XYZ'])?.join()==='0,7'&&native.records(Buffer.from('abc\n'),Buffer.from('b'))?.join()==='0,3')cached=native;
 }catch{cached=null}
 return cached;
}
function matching(buffer,needle){
 if(!Buffer.isBuffer(buffer)||buffer.length<8192||!Buffer.isBuffer(needle)||!needle.length||buffer.length>16777216)return null;
 try{return current()?.records(buffer,needle)??null}catch{return null}
}
module.exports={current,matching};
