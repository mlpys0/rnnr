/* Shared private-name protection. Only the encrypted dictionary is public. */
(() => {
  'use strict';
  const marker = /⟦N(\d{2,3})⟧/g;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const un64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const configURL = new URL('identity-data.json', document.currentScript.src).href;
  const storageKey = 'rnnrIdentityKeyV1';
  const mask = '＊＊';
  function validateConfig(c) {
    if (!c || c.version !== 1 || c.iterations !== 600000 || typeof c.salt !== 'string' || typeof c.iv !== 'string' || typeof c.ciphertext !== 'string') throw new Error('名前の認証設定を読み込めません。');
    return c;
  }
  async function fetchConfig() {
    const response = await fetch(configURL, {cache:'no-store'});
    if (!response.ok) throw new Error('名前の認証設定が見つかりません。');
    return validateConfig(await response.json());
  }
  async function derive(password, config) {
    if (!globalThis.crypto?.subtle) throw new Error('HTTPSで開いてください。');
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2',salt:un64(config.salt),iterations:config.iterations,hash:'SHA-256'},base,{name:'AES-GCM',length:256},true,['encrypt','decrypt']);
  }
  async function decrypt(config, key) {
    validateConfig(config);
    const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(config.iv)},key,un64(config.ciphertext));
    const names = JSON.parse(dec.decode(bytes));
    if (!Array.isArray(names) || !names.length || names.length > 999 || names.some(n=>typeof n!=='string'||!n.length)) throw new Error('名前のデータが不正です。');
    return names;
  }
  async function unlock(config,password) {
    const key = await derive(password,config);
    const names = await decrypt(config,key);
    return {key,names};
  }
  async function makeConfig(names,password) {
    if (password.length < 6) throw new Error('パスワードは6文字以上にしてください。');
    const config = {version:1,iterations:600000,salt:b64(crypto.getRandomValues(new Uint8Array(16))),iv:b64(crypto.getRandomValues(new Uint8Array(12)))};
    const key = await derive(password,config);
    config.ciphertext = b64(await crypto.subtle.encrypt({name:'AES-GCM',iv:un64(config.iv)},key,enc.encode(JSON.stringify(names))));
    return config;
  }
  const token = i => '⟦N'+String(i).padStart(2,'0')+'⟧';
  const reveal = (value,names) => value.replace(marker,(_,i)=>names?.[Number(i)] ?? mask);
  function protect(value,names) {
    const pairs = names.map((n,i)=>[n,i]).sort((a,b)=>b[0].length-a[0].length);
    const pattern = new RegExp(pairs.map(([n])=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gi');
    const map = new Map(pairs);
    const lower = new Map(pairs.map(([n,i])=>[n.toLowerCase(),i]));
    return value.replace(pattern, n=>token(map.get(n) ?? lower.get(n.toLowerCase())));
  }
  // Include inert template contents, attributes, and comments. Do not alter script/style code.
  function visit(root, text, attr, comment) {
    for(const node of Array.from(root.childNodes || [])) {
      if(node.nodeType===3) text(node);
      else if(node.nodeType===8) comment?.(node);
      else if(node.nodeType===1) {
        if(['SCRIPT','STYLE'].includes(node.tagName)) continue;
        for(const a of Array.from(node.attributes)) attr(node,a);
        if(node.tagName==='TEMPLATE') visit(node.content,text,attr,comment);
        else visit(node,text,attr,comment);
      }
    }
  }
  function transform(doc, fn) {
    visit(doc,n=>{n.data=fn(n.data)},(e,a)=>{const v=fn(a.value);if(v!==a.value)e.setAttribute(a.name,v)},n=>{n.data=fn(n.data)});
    return doc;
  }
  // Fail closed if a name spans formatting elements. The editor can then remove the split formatting.
  function assertNoSplitNames(doc,names) {
    const check = root => {
      const text = root.textContent || '';
      if (protect(text,names)!==text) throw new Error('名前が複数の文字装飾に分かれています。名前全体の装飾を解除するか、名前を打ち直してください。');
      for(const t of root.querySelectorAll?.('template') || []) check(t.content);
    };
    // Ignore scripts/styles because the editor itself does not change them.
    const copy=doc.cloneNode(true);
    copy.querySelectorAll('script,style').forEach(n=>n.remove());
    check(copy.body);
  }
  function publicDoc(doc,names) {
    const copy=doc.cloneNode(true);
    // Social previews never reveal the identity, even after password entry.
    copy.querySelectorAll('meta[content]').forEach(m=>{if(/^(og:|twitter:)/.test(m.getAttribute('property')||m.getAttribute('name')||''))m.setAttribute('content',reveal(protect(m.content,names),null));});
    visit(copy,()=>{},(element,a)=>{
      if(!['src','href','srcset'].includes(a.name))return;
      let decoded=a.value;try{decoded=decodeURIComponent(decoded)}catch{}
      if(protect(decoded,names)!==decoded)throw new Error('画像・リンクのURLに非公開名が含まれています。名前を含まないURLに変更してください。');
    });
    transform(copy,v=>protect(v,names));
    assertNoSplitNames(copy,names);
    const html='<!DOCTYPE html>\n'+copy.documentElement.outerHTML+'\n';
    if(protect(html,names)!==html)throw new Error('公開用HTMLに非公開名が残っています。保存を中止しました。');
    return html;
  }
  window.RnnrIdentity = {fetchConfig,validateConfig,unlock,makeConfig,reveal,protect,transform,publicDoc};
  if (!document.documentElement.hasAttribute('data-identity-page')) return;
  const entries=[];
  const hasToken = v => /⟦N\d{2,3}⟧/.test(v);
  visit(document,n=>{if(hasToken(n.data))entries.push({node:n,raw:n.data})},(e,a)=>{if(hasToken(a.value))entries.push({node:e,attr:a.name,raw:a.value})});
  function apply(names) {
    for(const e of entries) {
      const v=reveal(e.raw,names);
      if(e.attr)e.node.setAttribute(e.attr,v);else e.node.data=v;
    }
    // A lightbox may have copied its alt text before session restoration.
    const lightbox=document.getElementById('lightbox-image');
    if(lightbox?.getAttribute('src')) {
      const match=Array.from(document.querySelectorAll('.lightbox-trigger')).find(a=>a.getAttribute('href')===lightbox.getAttribute('src'));
      if(match)lightbox.alt=match.querySelector('img')?.alt || '';
    }
  }
  apply(null);
  const panel=document.getElementById('identity-panel');
  const form=document.getElementById('identity-form');
  const input=document.getElementById('identity-password');
  const status=document.getElementById('identity-status');
  const lock=document.getElementById('identity-lock');
  const submit=form.querySelector('button');
  function setOpen(open) {form.hidden=open;lock.hidden=!open;panel.dataset.unlocked=String(open);status.textContent=open?'名前を表示しています。':'名前は非公開です。';}
  function clearSession() {try{sessionStorage.removeItem(storageKey)}catch{}}
  function remember(key,config) {return crypto.subtle.exportKey('raw',key).then(raw=>{try{sessionStorage.setItem(storageKey,JSON.stringify({key:b64(raw),salt:config.salt}))}catch{}});}
  let currentNames=null;
  let busy=false;
  function closeCopiedRecords() {
    const mainModal=document.getElementById('story-record-modal');
    if(mainModal?.open)mainModal.close?.();
    const privateModal=document.getElementById('record-modal');
    if(privateModal?.classList.contains('is-open')&&typeof window.closeRecord==='function')window.closeRecord();
  }
  async function restoreSession(){
    let saved;
    try{saved=JSON.parse(sessionStorage.getItem(storageKey)||'null')}catch{}
    if(!saved)return;
    busy=true;submit.disabled=true;status.textContent='認証を確認しています…';
    try{
      const config=await fetchConfig();
      if(saved.salt!==config.salt)throw new Error('認証設定が更新されました。');
      const key=await crypto.subtle.importKey('raw',un64(saved.key),{name:'AES-GCM'},false,['decrypt']);
      currentNames=await decrypt(config,key);closeCopiedRecords();apply(currentNames);setOpen(true);
    }catch{clearSession();setOpen(false)}finally{busy=false;submit.disabled=false;}
  }
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!input.value)return;
    busy=true;submit.disabled=true;status.textContent='認証しています…';
    try{
      const config=await fetchConfig();
      const result=await unlock(config,input.value);
      await remember(result.key,config);
      currentNames=result.names;closeCopiedRecords();apply(currentNames);setOpen(true);
    }catch(error){status.textContent=error.name==='OperationError'?'パスワードが違います。':(error.message||'認証できませんでした。');}
    finally{input.value='';busy=false;submit.disabled=false;}
  });
  lock.addEventListener('click',()=>{clearSession();currentNames=null;apply(null);closeCopiedRecords();setOpen(false);});
  window.addEventListener('pagehide',()=>{if(currentNames){closeCopiedRecords();apply(null);}});
  window.addEventListener('pageshow',e=>{if(e.persisted){closeCopiedRecords();currentNames=null;apply(null);setOpen(false);restoreSession();}});
  setOpen(false);restoreSession();
})();
