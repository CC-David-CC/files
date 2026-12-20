import {prepareVectorInput,verifyVectorOutput} from './vector-artwork.mjs';
import {createCheckedCopy} from './checked-copy.mjs';

const messages = Object.freeze({
  invalid_input:'Give a full /workspace/ PNG path, a horizontal flip and a different PNG filename in the same folder.',
  unavailable:'Check PhotoCraft and Files. The copy was not confirmed.',
  source_changed:'The original is missing or changed. Check the latest image in Files.',
  device_conflict:'Finish syncing the image and resolve local conflicts in Files first.',
  unsupported_photo:'Choose a still 8-bit RGB or RGBA PNG up to 16 MiB, 4096 per side and 4,194,304 pixels.',
  photo_failed:'The flipped image could not be verified. Inspect the PhotoCraft project and Files before trying again.',
  destination_exists:'That copy name is already in use. Choose a different PNG filename.',
  insufficient_storage:'There is not enough storage for the copy. Check the available space in Files.',
  cancelled:'The request ended. Check Files and the imported project.',
  unconfirmed_save:'The new PNG could not be verified. Check Files before doing anything else. Do not retry automatically.'
});

const vectorMessages = Object.freeze({
  ...messages,
  invalid_input:'Give a full /workspace/ SVG path, a horizontal flip and a different SVG filename in the same folder.',
  unavailable:'Check VectorCraft and Files. The copy was not confirmed.',
  unsupported_photo:'Choose a simple SVG under 256 KiB with one to 128 solid rectangles on one artboard.',
  photo_failed:'The mirrored vector export was not verified. Check VectorCraft and Files before trying again.',
  destination_exists:'That copy name is already in use. Choose a different SVG filename.',
  unconfirmed_save:'The new SVG could not be verified. Check Files before doing anything else. Do not retry automatically.'
});

export function vectorFailure(error) {
  return safeMessage(error,vectorMessages);
}

export function photoFailure(error) {
  return safeMessage(error,messages);
}

function safeMessage(error,messages) {
  try {
    if (typeof error?.code === 'string' && Object.hasOwn(messages,error.code)) return messages[error.code];
  } catch {}
  return messages.unconfirmed_save;
}

const png = name => /^.+\.png$/iu.test(name) && !/["<>|]/u.test(name);
const side = n => n > 0 && n <= 4096;

// Bound the import before either decoder sees it. Do not silently flatten
// animations, rotate from EXIF or pass embedded compressed profiles to WASM.
// PhotoCraft embeds this exact sRGB chunk even in a reopened PNG. Accept
// its own export without inflating an arbitrary profile from Files.
const editorProfile = 'f5722ad76519c712f4dea6effe9addddb581f7a4b26c17f22df52692f8a10bcf';
export async function pngSize(bytes,digest) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 45 || bytes.length > 20*1024*1024) return;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (view.getUint32(0)!==0x89504e47 || view.getUint32(4)!==0x0d0a1a0a ||
      view.getUint32(8)!==13 || view.getUint32(12)!==0x49484452 ||
      bytes[24]!==8 || ![2,6].includes(bytes[25])) return;
  const width = view.getUint32(16), height = view.getUint32(20);
  if (!side(width) || !side(height) || width*height>4194304) return;
  let data=false, profile=false;
  for (let i=33, n=0; i+12<=bytes.length && ++n<=8192;) {
    const size=view.getUint32(i), type=String.fromCharCode(...bytes.subarray(i+4,i+8));
    i+=size+12;
    if (type==='IEND') return data && !size && i===bytes.length ? {width,height} : undefined;
    if (type==='IDAT') data=true;
    else if (type==='iCCP') {
      if (data || profile || size!==399 || await digest(bytes.subarray(i-size-4,i-4))!==editorProfile) return;
      profile=true;
    }
    else if (!['PLTE','sRGB','gAMA','cHRM','pHYs','sBIT','tRNS','bKGD','tIME','tEXt'].includes(type)) return;
  }
}
async function pixels(bytes,{width,height},vector) {
  let image,url;
  try {
    if (vector) {
      // Only the normalized geometry is decoded, never arbitrary SVG.
      image = new Image();
      url = URL.createObjectURL(new Blob([bytes],{type:'image/svg+xml'}));
      image.src=url;
      await image.decode();
    } else image = await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    if (image.width!==width || image.height!==height) throw Error();
    const canvas = new OffscreenCanvas(width,height);
    const ctx = canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    const data = ctx.getImageData(0,0,width,height).data;
    canvas.width=canvas.height=1;
    return new Uint32Array(data.buffer,data.byteOffset,width*height);
  } finally {
    if (url) URL.revokeObjectURL(url);
    else image?.close?.();
  }
}

export const flipPhotoCopy = options => flipArtwork(options,false);
export const flipVectorCopy = options => flipArtwork(options,true);

function flipArtwork(options,vector) {
  const ext=vector?'svg':'png';
  const accepts=vector ? name=>/^.+\.svg$/iu.test(name) && !/["<>|]/u.test(name) : png;
  const {output,editPhoto}=options;
  return createCheckedCopy(options,{
    available:typeof editPhoto==='function',messages:vector?vectorMessages:messages,formatFor:name=>accepts(name)&&ext,
    validNames:(source,name)=>accepts(name)&&name.normalize('NFC').toLowerCase()!==source.normalize('NFC').toLowerCase(),
    maxBytes:vector?262144:16*1024*1024,unsupported:'unsupported_photo',
    async prepare({path,expected,execute,inspect,signal,device,guard,digest,stop,stage}) {
      const run = (operation,args) => execute(operation,args,{
        revision:inspect().revision,signal,convertedCopy:operation==='import'
      });
      await device();
      const {sha256,acceptedRevision}=expected;
      const binding={path,expectedRevision:sha256,acceptedRevision};
      const source=await run('download',binding);
      if (source.data?.byteLength!==expected.bytes || await digest(source.data)!==sha256) stop('source_changed');
      stage('unsupported_photo');
      const size=vector ? prepareVectorInput(source.data) : await pngSize(source.data,digest);
      if (!size) stop('unsupported_photo');
      const input=vector ? size.bytes : source.data;
      const before=await pixels(input,size,vector);
      stage('photo_failed');
      const {width,height,bytes,objects}=await editPhoto(path.split('/').at(-1),input.slice().buffer);
      guard();
      const afterSize=vector ? verifyVectorOutput(bytes,size) : await pngSize(bytes,digest);
      if (vector && objects!==size.objects) stop('photo_failed');
      if (width!==size.width || height!==size.height || afterSize?.width!==width || afterSize.height!==height)
        stop('photo_failed');
      const after=await pixels(vector ? afterSize.bytes : bytes,size,vector);
      for (let y=0; y<height; y++) {
        for (let x=0; x<width; x++) {
          if (before[y*width+x]!==after[y*width+width-1-x]) stop('photo_failed');
        }
      }
      const blob=new Blob([bytes],{type:vector?'image/svg+xml':'image/png'});
      return {info:{...size,bytes:blob.size},save:()=>run('import',{
        ...binding,expectedDirectory:inspect().directory,name:output,blob
      })};
    },
    summary:({width,height,objects})=>({width,height,...(vector && {objects}),operation:'flipped horizontally'})
  });
}
