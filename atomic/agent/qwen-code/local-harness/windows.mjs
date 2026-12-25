// Adapt only a built-in read in the selected Windows workspace. Qwen still validates the full
// replacement and applies its normal permission checks. No permission decision is returned.
import fs from 'node:fs';
import path from 'node:path';
import {allowed} from './core.mjs';
const localDrive=s=>process.platform==='win32'&&typeof s==='string'&&/^[A-Za-z]:[\\/]/.test(s)&&path.parse(s).root!==s;
export function readPath(root,tool,args){
 if(!localDrive(root)||tool!=='read_file'||!args||typeof args.file_path!=='string')return null;
 const raw=args.file_path;
 if(!raw||raw.length>700||/[\x00-\x1f\x7f*?"<>|\u202a-\u202e\u2066-\u2069]/.test(raw))return null;
 // Only the unambiguous extra slash of a local drive path, or a plain project-relative name.
 const prefixed=/^\/[a-z]:[\\/]/i.test(raw);
 if(!prefixed&&(/^[\\/]/.test(raw)||raw.includes(':')))return null;
 const clean=prefixed?raw.slice(1):raw.replace(/^\.[\\/]/,'');
 const parts=(prefixed?clean.slice(3):clean).split(/[\\/]/);
 if(!parts.length||parts.some(x=>!x||x==='.'||x==='..'||/[ .]$/.test(x)||/:/.test(x)||/^(?:con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(x)))return null;
 try{
  const absolute=path.resolve(root,clean);
  const f=allowed(root,absolute);
  if(!f)return null;
  const file=path.join(root,f);
  if(file.toLowerCase()!==absolute.toLowerCase())return null;
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)return null;
  if(fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase())return null;
  return {...args,file_path:file};
 }catch{return null}
}
export function winTools(tools,cwd){
 if(!localDrive(cwd))return tools;
 return tools.map(t=>{
   const f=t?.function,a=f?.parameters?.properties?.file_path;
   if(!['read_file','edit','write_file'].includes(f?.name)||!a||a.type!=='string'||typeof a.description!=='string'||typeof f.description!=='string')return t;
   // Preserve the policy, safety notes, full parameter set and file size/format guidance.
   let description=f.description;
   let hint=a.description;
   if(f.name==='read_file'&&description.includes('The file_path argument MUST be an absolute path. Resolve relative user paths against the applicable project root first.')){
     description=description.replace('The file_path argument MUST be an absolute path. Resolve relative user paths against the applicable project root first.','For existing project sources prefer short relative paths like src/main.js. The local hook resolves them against the selected folder. Use a full Windows drive path otherwise.');
     hint='Existing local source: project-relative path like src/main.js. Otherwise use a Windows absolute path like C:/work/src/main.js, with no slash before the drive.';
   }else if(f.name==='edit'&&hint==="The absolute path to the file to modify. Must start with '/'."){
     hint='The absolute Windows path to modify. Start with a drive letter, e.g. C:/work/src/main.js. No leading slash before the drive.';
   }else if(f.name==='write_file'&&hint.includes('/home/user/project/file.txt')){
     hint=hint.replace('/home/user/project/file.txt','C:/work/file.txt');
   }else return t;
   const parameters={...f.parameters,properties:{...f.parameters.properties,file_path:{...a,description:hint}}};
   return {...t,function:{...f,description,parameters}};
 });
}
