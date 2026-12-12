/*
 * site.js
 * Small things shared by the public pages (index, sign up, log in).
 * To change the credit line or where players go after logging in, edit the two lines below.
 */
const SITE = {
  credit: 'Developed & maintained by Appiah Kubi Ishmael',
  afterLogin: 'home.html',    // the page players land on after signing up or logging in
  // The "About the developer" button opens this address (your personal website). Change it after you deploy it.
  developerSite: 'https://about-cxxv.onrender.com'
};

document.querySelectorAll('[data-developer]').forEach(a => { a.href = SITE.developerSite; });

// Fill every credit line on the page.
document.querySelectorAll('[data-credit]').forEach(el => { el.textContent = SITE.credit; });

// Draw a sample 10 x 10 board in the middle of a game (index page only).
(function drawDemoBoard() {
  const layer = document.getElementById('demoPieces');
  if (!layer) return;
  const N = 10;
  const pieces = new Map();                                   // "row,col" -> { color, king }
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if ((r + c) % 2) continue;                              // pieces sit on dark squares only
      if (r < 4) pieces.set(r + ',' + c, { color: 'y', king: false });
      else if (r >= 6) pieces.set(r + ',' + c, { color: 'b', king: false });
    }
  }
  ['3,2', '3,6', '2,6', '6,1', '6,5', '7,4'].forEach(k => pieces.delete(k));   // pieces already captured
  pieces.set('4,4', { color: 'y', king: false });             // pieces that have moved forward
  pieces.set('5,3', { color: 'b', king: false });
  pieces.set('2,4', { color: 'b', king: true });              // a blue king deep in yellow's side
  layer.innerHTML = [...pieces].map(([k, p]) => {
    const [r, c] = k.split(',').map(Number);
    return `<div class="piece ${p.color}${p.king ? ' k' : ''}" style="left:${c * 10}%;top:${r * 10}%"><i></i></div>`;
  }).join('');
})();