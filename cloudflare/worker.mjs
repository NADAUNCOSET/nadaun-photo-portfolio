import {publicAdPolicy} from './adsense.mjs';
import {publicPaths,manifestRoutes} from './public-routes.mjs';
import {contact} from './contact-adapter.mjs';
import * as share from './share-route.mjs';
import * as image from './share-image-route.mjs';
import * as preview from './preview-runtime.mjs';
const PHOTO=true;
function photoCacheVersion(env){return typeof env?.PHOTO_CACHE_VERSION==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(env.PHOTO_CACHE_VERSION)?env.PHOTO_CACHE_VERSION:null}
function versionedPhoto(url,env){const target=new URL(url),version=photoCacheVersion(env);if(version&&target.hostname==='media.nadaun.co'&&target.pathname.startsWith('/photo/'))target.searchParams.set('_r2v',version);return target}
function versionedRedirect(response,env){const location=response.headers.get('Location');if(!location||![301,302,303,307,308].includes(response.status))return response;const target=versionedPhoto(location,env);if(target.href===location)return response;const headers=new Headers(response.headers);headers.set('Location',target.href);return new Response(response.body,{status:response.status,statusText:response.statusText,headers})}
const security={'X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN','Referrer-Policy':'no-referrer','Strict-Transport-Security':'max-age=31536000'};
const localHosts=new Set(['localhost','127.0.0.1','[::1]']);
function httpsRedirect(url){if(url.protocol!=='http:'||localHosts.has(url.hostname))return null;const target=new URL(url);target.protocol='https:';return new Response(null,{status:308,headers:{Location:target.href,'Cache-Control':'public, max-age=3600'}})}
// Static sitemap pages plus every published work link generated from the deployed catalog.
async function sitemap(request,env){const base=await env.ASSETS.fetch(new Request(new URL('/sitemap.xml',request.url)));if(!base.ok)return base;const entries=PHOTO?preview.sitemapEntries():preview.sitemapEntries(await preview.loadManifest());const xml=(await base.text()).replace('</urlset>',()=>'\n'+entries+'\n</urlset>');return new Response(xml,{headers:{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'public, max-age=0, s-maxage=3600'}})}
function contactMutationGuard(request){
 if(['GET','HEAD'].includes(request.method))return null;
 const target=new URL(request.url);
 if(target.protocol!=='https:'||request.headers.get('Origin')!==target.origin)return Response.json({error:'Forbidden request origin'},{status:403,headers:{'Cache-Control':'no-store'}});
 if(request.method==='OPTIONS')return new Response(null,{status:405,headers:{Allow:'POST','Cache-Control':'no-store'}});
 return null;
}
function finish(response,head=false){const headers=new Headers(response.headers);for(const [k,v]of Object.entries(security))headers.set(k,v);return new Response(head?null:response.body,{status:response.status,statusText:response.statusText,headers})}
function assetRequest(request){const url=new URL(request.url);if(url.pathname==='/')url.pathname='/index.html';return new Request(url,request)}
export default {async fetch(request,env){
 const url=new URL(request.url),head=request.method==='HEAD';let pathname;
 const secure=httpsRedirect(url);if(secure)return finish(secure,head);
 try{pathname=decodeURIComponent(url.pathname)}catch{return finish(new Response('Bad request',{status:400}),head)}
 if(pathname.split('/').some(p=>p.startsWith('.'))||pathname.includes('\\')||pathname.includes('\0'))return finish(new Response('Not found',{status:404}),head);
 if(pathname==='/api/contact'){const denied=contactMutationGuard(request);if(denied)return finish(denied);return finish(await contact(request,env));}
 if(!['GET','HEAD'].includes(request.method))return finish(new Response('Method not allowed',{status:405,headers:{Allow:'GET, HEAD'}}));
 if(PHOTO&&pathname==='/nadaun-portfolio.html'){
  return finish(new Response(null,{status:301,headers:{Location:new URL('/',url).href,'Cache-Control':'public, max-age=86400'}}),head);
 }
 if(PHOTO&&pathname.startsWith('/images/')){
  const target=new URL('https://media.nadaun.co/photo/'+pathname.slice('/images/'.length));target.search=url.search;
  return finish(new Response(null,{status:307,headers:{Location:versionedPhoto(target,env).href}}),head);
 }
 const imageMatch=pathname.match(PHOTO?/^\/share-image\/([0-9]+)[.]webp$/:/^\/share-image\/([a-f0-9]{20})[.]jpg$/);
 if(imageMatch||pathname==='/api/share-image'){
  if(imageMatch)url.searchParams.set(PHOTO?'project':'image',imageMatch[1]);
  return finish(versionedRedirect(await image[head?'HEAD':'GET'](new Request(url,{method:request.method})),env),head);
 }
 if(Object.hasOwn(manifestRoutes,pathname)){
  try{const r=await fetch(manifestRoutes[pathname],{method:request.method,headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('metadata');return finish(r,head)}
  catch{console.error(JSON.stringify({event:'public_manifest_unavailable',path:pathname}));return finish(Response.json({error:'Public gallery metadata temporarily unavailable'},{status:502,headers:{'Cache-Control':'no-store'}}),head)}
 }
 if(pathname==='/sitemap.xml')return finish(await sitemap(request,env),head);
 if(pathname==='/ads.txt')return finish(await env.ASSETS.fetch(new Request(new URL('/ads.txt',request.url),request)),head);
 if(pathname!=='/'&&publicPaths.includes(pathname))return finish(await publicAdPolicy(await env.ASSETS.fetch(assetRequest(request)),pathname,head),head);
 if(pathname==='/api/share')return finish(await publicAdPolicy(await share[head?'HEAD':'GET'](request),pathname,head),head);
 const gallery=pathname==='/'?'':pathname.slice(1).replace(/\/$/,'');
 if(PHOTO||pathname==='/'||/^(brand|beauty|vcr|portrait(?:\/(brand|beauty|vcr))?)\/?$/.test(gallery)){
  url.searchParams.set(PHOTO?'category':'gallery',gallery);
  if(pathname!=='/'&&pathname.endsWith('/'))url.searchParams.set('_canonical','1');
  return finish(await publicAdPolicy(await share[head?'HEAD':'GET'](new Request(url,{method:request.method})),pathname,head),head);
 }
 return finish(new Response('Not found',{status:404}),head);
}};
