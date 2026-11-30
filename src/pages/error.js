const p = new URLSearchParams(location.search);
const url = p.get('url') || '';
document.getElementById('url').textContent = url;
document.getElementById('desc').textContent = `${p.get('desc') || 'ERROR'} (${p.get('code') || '?'})`;
document.getElementById('retry').onclick = () => { if (/^https?:/.test(url)) location.href = url; };
document.documentElement.dataset.theme = p.get('theme') || 'dim';
