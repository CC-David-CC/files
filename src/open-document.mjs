// QCodex's signed workspace can already enumerate files. Keep that inventory
// in the browser and expose only matching, safe document labels to the caller.
export const descriptor = {
  id:'open_document',
  description:'Find and open a saved WebOS document by its exact filename or /workspace/ path. DOCX, XLSX, PPTX, PDF, SC, PCRAFT and DXF open in their editors. If more than one location matches, ask which one and stop. The user can click a location or reply with exactly one displayed location. Never pick a folder for the user or retry through the shell.',
  parameters:{type:'object',properties:{file:{type:'string',minLength:1,maxLength:2059}},
    required:['file'],additionalProperties:false},
};

const extension = {docx:'wordcraft',xlsx:'gridcraft',pptx:'deckcraft',pdf:'pdfcraft',sc:'solidcraft',pcraft:'photocraft',dxf:'cadcraft'};
const unsafe = /[\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u;
const unavailable = () => { throw Error('Choose the saved document in Files, then use Apps to connect its editor.'); };
const pathOK = path => typeof path==='string' && path.length<=2048 && !unsafe.test(path) &&
  path.split('/').every(part=>part && !part.startsWith('.') && part.trim()===part);

export function documentQuery(file) {
  if(typeof file!=='string')unavailable();
  const absolute=file.startsWith('/workspace/');
  const path=absolute?file.slice(11):file;
  const name=path.split('/').at(-1),ext=name.split('.').at(-1).toLowerCase();
  if(!pathOK(path)||(!absolute&&path.includes('/'))||!name.includes('.')||!Object.hasOwn(extension,ext))
    throw Error('Specify the exact DOCX, XLSX, PPTX, PDF, SC, PCRAFT or DXF filename or /workspace/ path.');
  return {name,path:absolute?path:null,app:extension[ext]};
}

// An incomplete inventory is not proof that an account has just one match.
// Never recurse from a missing or truncated page, or fall back to first hit.
async function pathsFor(files,query,guard) {
  guard();
  let inventory;
  try { inventory=await files.inventory(); } catch { unavailable(); }
  guard();
  if(inventory?.complete!==true||!Array.isArray(inventory.entries)||inventory.entries.length>2048)unavailable();
  const paths=[];
  for(const row of inventory.entries) {
    if(typeof row?.path!=='string'||typeof row.directory!=='boolean')unavailable();
    if(row.directory||row.path.split('/').at(-1)!==query.name)continue;
    if(!pathOK(row.path)||paths.includes(row.path)||paths.length>=8)unavailable();
    paths.push(row.path);
  }
  if(!paths.length||query.path&&!paths.includes(query.path))throw Error('No saved file matches that exact name or path.');
  return paths.sort();
}

export async function findDocuments(files,query,guard) {
  const paths=await pathsFor(files,query,guard);
  const rows=[];
  for(const path of paths) {
    guard();
    let version;
    try { version=await files.version(path); } catch { unavailable(); }
    guard();
    const {sha256,acceptedRevision}=version??{};
    if(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||
       typeof acceptedRevision!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,18}$/.test(acceptedRevision))unavailable();
    rows.push({path,sha256,acceptedRevision});
  }
  // A second, names-only check at dispatch covers a duplicate arriving
  // during a metadata read. A changed set always needs a fresh decision.
  async function verify(current) {
    const latest=await pathsFor(files,query,current);
    if(latest.length!==paths.length||latest.some((path,i)=>path!==paths[i]))unavailable();
  }
  return {rows,verify};
}
