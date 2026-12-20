// A small, editable drawing. Normalize accepted geometry into a new document
// rather than forwarding source XML, resources or metadata to the editor.
const NS='http://www.w3.org/2000/svg';
const XLink='http://www.w3.org/1999/xlink';
const problem='Choose a simple SVG with one to 128 solid rectangles on an integer-sized artboard.';
function requireShape(value) { if (!value) throw Error(problem); }
const number=value=>/^(?:0|[1-9]\d{0,3})$/.test(value) ? Number(value) : NaN;
function exact(node,fields) {
  requireShape(node.namespaceURI===NS && node.attributes.length<=fields.length &&
    Array.from(node.attributes).every(a=>fields.includes(a.name)));
}
function parse(bytes) {
  requireShape(bytes instanceof Uint8Array && bytes.length>0 && bytes.length<=262144);
  const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const body=xml.replace(/^\s*<\?xml\s+version="1\.0"(?:\s+encoding="UTF-8")?\s*\?>/iu,'');
  requireShape(!/[&]|<[!?]/u.test(body));
  const doc=new DOMParser().parseFromString(body,'image/svg+xml');
  const root=doc.documentElement;
  requireShape(root?.tagName==='svg' && root.getAttribute('xmlns')===NS);
  exact(root,['xmlns','xmlns:xlink','width','height','viewBox']);
  requireShape(!root.hasAttribute('xmlns:xlink') || root.getAttribute('xmlns:xlink')===XLink);
  const dim=k=>number(root.getAttribute(k)?.replace(/px$/u,''));
  // Responsive export omits both lengths. Treat its exact zero-origin
  // integer artboard as the intrinsic size, never guess one missing side.
  const responsive=!root.hasAttribute('width')&&!root.hasAttribute('height');
  const parts=root.getAttribute('viewBox')?.trim().split(/[\s,]+/u);
  const width=responsive ? number(parts?.[2]) : dim('width');
  const height=responsive ? number(parts?.[3]) : dim('height');
  const view='0 0 '+width+' '+height;
  requireShape(width>0 && height>0 && width<=4096 && height<=4096 && width*height<=4194304 &&
    (!root.hasAttribute('viewBox')||root.getAttribute('viewBox').trim().replace(/[\s,]+/gu,' ')===view));

  return {root,width,height,view};
}
export function prepareVectorInput(bytes) {
  const {root,width,height,view}=parse(bytes);
  // The manual Export As SVG dialog groups objects under layers and
  // defaults to numbered fill classes. Resolve only these literal colors.
  const colors=new Map(), rects=[];
  function contents(group,depth) {
    requireShape(depth<=16);
    for(const node of group.childNodes) {
      if(node.nodeType===3) { requireShape(!node.textContent.trim());continue; }
      requireShape(node.nodeType===1);
      if(node.tagName==='title'&&depth===0) {
        exact(node,[]);
        requireShape(!node.firstElementChild && node.textContent.length<=512);
      } else if(node.tagName==='defs'&&depth===0&&!rects.length&&!colors.size) {
        exact(node,[]);
        const style=node.firstElementChild;
        requireShape(node.children.length===1 && style.tagName==='style' && !style.firstElementChild);
        exact(style,[]);
        let start=0;
        const css=style.textContent.trim();
        const rule=/\s*\.(cls-\d{1,4})\s*\{\s*fill\s*:\s*(#[a-f0-9]{6})\s*;?\s*\}/iyu;
        while(start<css.length) {
          const match=rule.exec(css);
          requireShape(match && !colors.has(match[1]) && colors.size<128);
          colors.set(match[1],match[2]);
          start=rule.lastIndex;
        }
      } else if(node.tagName==='g') {
        exact(node,['id','data-name']);
        contents(node,depth+1);
      } else {
        requireShape(node.tagName==='rect'&&!node.firstElementChild&&!node.textContent.trim()&&rects.length<128);
        exact(node,['x','y','width','height','fill','class','id','data-name']);
        const x=number(node.getAttribute('x')??'0'),y=number(node.getAttribute('y')??'0');
        const w=number(node.getAttribute('width')),h=number(node.getAttribute('height'));
        requireShape(node.hasAttribute('fill')!==node.hasAttribute('class'));
        const color=node.getAttribute('fill')??colors.get(node.getAttribute('class'));
        requireShape(w>0 && h>0 && x+w<=width && y+h<=height && /^#[a-f0-9]{6}$/iu.test(color));
        rects.push('<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+color.toLowerCase()+'"/>');
      }
    }
  }
  contents(root,0);
  requireShape(rects.length);
  const xml='<svg xmlns="'+NS+'" width="'+width+'" height="'+height+'" viewBox="'+view+'">'+rects.join('')+'</svg>';
  return {width,height,objects:rects.length,bytes:new TextEncoder().encode(xml)};
}

// The native output must itself be safe to open with this same command.
// Render a fresh projection. Input metadata is never inserted into the page.
export function verifyVectorOutput(bytes,source) {
  const exported=prepareVectorInput(bytes);
  requireShape(exported.width===source.width && exported.height===source.height && exported.objects===source.objects);
  return exported;
}
