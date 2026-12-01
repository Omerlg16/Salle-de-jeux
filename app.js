/* Salle de jeux : app connectée à Supabase, avec file d'attente hors ligne. */
{
const CFG = window.SDJ_CONFIG;
const sb = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, storageKey: 'sdj-auth' } });
const $ = s => document.querySelector(s);
const dlg = $('#dlg');

/* ===== Outils ===== */
const fc = n => Math.round(n || 0).toLocaleString('fr-FR') + ' FC';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const hm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dfr = t => new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
const ms = v => v ? new Date(v).getTime() : null;
const iso = t => t ? new Date(t).toISOString() : null;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
function mmss(d) { const neg = d < 0; d = Math.abs(d); const m = Math.floor(d / 60000), s = Math.floor(d % 60000 / 1000); return (neg ? '+' : '') + m + ':' + String(s).padStart(2, '0'); }
function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
function box(html) { dlg.innerHTML = html; dlg.showModal(); }
function msg(t) { box(`<p>${esc(t)}</p><div class="row"><button class="pri" data-close>OK</button></div>`); }
dlg.addEventListener('click', e => { if (e.target.closest('[data-close]')) dlg.close(); });

/* ===== État ===== */
let me = null, view = null, periode = 'mois';
let db = vide();
function vide() { return { profils: [], postes: [], forfaits: [], charges: [], tauxUSD: 2800, parties: [], depenses: [], caisses: [], dettes: [] }; }
let outbox = [];
const cacheKey = () => 'sdj-cache-' + (me?.id || '');
const outKey = () => 'sdj-outbox-' + (me?.id || '');
const nom = id => db.profils.find(p => p.id === id)?.nom || '?';
const forfait = id => db.forfaits.find(f => f.id === id);
const poste = id => db.postes.find(p => p.id === id);
const valides = () => db.parties.filter(p => !p.annulee);
const actives = () => db.parties.filter(p => !p.fin && !p.annulee);
const toFC = (m, dev) => dev === 'USD' ? m * db.tauxUSD : m;
const roleName = r => ({ admin: 'Super utilisateur', patron: 'Patron', gerant: 'Gérant' }[r]);

/* ===== Conversion serveur <-> app ===== */
const fromSrv = {
  parties: r => ({ id: r.id, posteId: r.poste_id, forfaitId: r.forfait_id, prix: r.prix, debut: ms(r.debut), fin: ms(r.fin), parId: r.par, demandeAnnul: r.demande_annulation, annulee: r.annulee, refus: r.refusee }),
  depenses: r => ({ id: r.id, t: ms(r.le), libelle: r.libelle, montant: +r.montant, devise: r.devise, caisse: r.de_la_caisse, parId: r.par, annulee: r.annulee }),
  caisses: r => ({ id: r.id, jour: r.jour, t: ms(r.le), declare: r.declare, parId: r.par }),
  dettes: r => ({ id: r.id, t: ms(r.le), proprioId: r.proprietaire, type: r.type, montant: r.montant, caisse: r.de_la_caisse, parId: r.par })
};

/* ===== Chargement ===== */
async function charger() {
  if (!navigator.onLine || outbox.length) return;
  const debutAnnee = new Date(new Date().getFullYear(), 0, 1).toISOString();
  const q = await Promise.all([
    sb.from('profils').select('*'),
    sb.from('postes').select('*').order('nom'),
    sb.from('forfaits').select('*').eq('actif', true).order('console', { ascending: false }).order('prix'),
    sb.from('charges').select('*'),
    sb.from('reglages').select('*').maybeSingle(),
    sb.from('parties').select('*').gte('debut', debutAnnee).order('debut'),
    sb.from('depenses').select('*').gte('le', debutAnnee).order('le'),
    sb.from('caisses').select('*').order('jour'),
    me.role === 'gerant' ? Promise.resolve({ data: [] }) : sb.from('dettes').select('*').order('le')
  ]);
  const err = q.find(r => r.error);
  if (err) { console.warn(err.error); return; }
  const [pr, po, fo, ch, re, pa, de, ca, dt] = q.map(r => r.data);
  db = {
    profils: pr, postes: po.map(p => ({ id: p.id, nom: p.nom, console: p.console, etat: p.etat })),
    forfaits: fo.map(f => ({ id: f.id, console: f.console, jeu: f.jeu, label: f.libelle, minutes: f.minutes, prix: f.prix })),
    charges: ch, tauxUSD: re ? +re.taux_usd : 2800,
    parties: pa.map(fromSrv.parties), depenses: de.map(fromSrv.depenses), caisses: ca.map(fromSrv.caisses), dettes: dt.map(fromSrv.dettes)
  };
  store(cacheKey(), db);
  render();
}

/* ===== Écritures : appliquées tout de suite, envoyées dès qu'il y a du réseau ===== */
function ecrire(table, type, id, data) {
  outbox.push({ table, type, id, data });
  store(outKey(), outbox); store(cacheKey(), db);
  envoyer();
}
let envoiEnCours = false;
async function envoyer() {
  if (envoiEnCours || !navigator.onLine) return etatReseau();
  envoiEnCours = true; etatReseau();
  while (outbox.length && navigator.onLine) {
    const o = outbox[0];
    const r = o.type === 'insert' ? await sb.from(o.table).insert(o.data)
      : await sb.from(o.table).update(o.data).eq('id', o.id);
    if (r.error) {
      const reseau = !r.error.code || /fetch|network/i.test(r.error.message || '');
      if (reseau) break;
      console.warn('Refusé par le serveur', o, r.error);
      outbox.shift(); store(outKey(), outbox);
      msg('Une saisie a été refusée par le serveur : ' + (r.error.message || r.error.code));
      continue;
    }
    outbox.shift(); store(outKey(), outbox);
  }
  envoiEnCours = false; etatReseau();
  if (!outbox.length) charger();
}
function etatReseau() {
  const n = $('#net'); if (!n) return;
  const att = outbox.length ? ` · ${outbox.length} en attente` : '';
  n.textContent = (navigator.onLine ? '● en ligne' : '○ hors ligne') + att;
  n.style.color = navigator.onLine && !outbox.length ? 'var(--ok)' : 'var(--warn)';
}
addEventListener('online', envoyer); addEventListener('offline', etatReseau);
setInterval(() => { if (outbox.length) envoyer(); }, 30000);

/* ===== Connexion ===== */
const email = ident => ident.includes('@') ? ident.trim().toLowerCase() : ident.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '') + '@' + CFG.domaine;
function renderLogin(info) {
  $('#nav').hidden = true; $('#who').textContent = '';
  $('#app').innerHTML = `<form class="card login" id="flog"><h2>Connexion</h2>
   <label for="li">Identifiant</label><input id="li" autocomplete="username" autocapitalize="none" placeholder="ex. omer, gerant">
   <label for="lp">Mot de passe</label><input id="lp" type="password" autocomplete="current-password">
   <div style="margin-top:14px"><button class="pri" style="width:100%">Entrer</button></div>
   ${info ? `<p class="muted">${esc(info)}</p>` : ''}
   <p class="muted">Première utilisation ? <a href="#" id="lfirst">Créer le compte du super utilisateur</a></p></form>`;
  $('#flog').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword({ email: email($('#li').value), password: $('#lp').value });
    if (error) return msg(navigator.onLine ? 'Identifiant ou mot de passe incorrect.' : 'Pas de connexion internet.');
    demarrer();
  };
  $('#lfirst').onclick = e => { e.preventDefault(); renderPremier(); };
}
function renderPremier() {
  $('#app').innerHTML = `<form class="card login" id="fpre"><h2>Compte du super utilisateur</h2>
   <p class="muted">À faire une seule fois. Ce compte gère tous les autres.</p>
   <label for="pn">Votre nom</label><input id="pn" value="Omer">
   <label for="pi">Identifiant</label><input id="pi" value="omer" autocapitalize="none">
   <label for="pp">Mot de passe (6 caractères minimum)</label><input id="pp" type="password" autocomplete="new-password">
   <div class="row" style="margin-top:14px"><button type="button" id="pback">Retour</button><button class="pri">Créer</button></div></form>`;
  $('#pback').onclick = () => renderLogin();
  $('#fpre').onsubmit = async e => {
    e.preventDefault();
    const { data, error } = await sb.auth.signUp({ email: email($('#pi').value), password: $('#pp').value });
    if (error) return msg('Création impossible : ' + error.message);
    if (!data.session) return msg("Le compte est créé mais doit être confirmé par e-mail. Dans Supabase, désactivez « Confirm email » puis recommencez.");
    const r = await sb.rpc('premier_admin', { nom: $('#pn').value.trim() || 'Omer' });
    if (r.error) { await sb.auth.signOut(); return msg('Impossible : ' + r.error.message); }
    demarrer();
  };
}
async function demarrer() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return renderLogin();
  const uid = session.user.id;
  let profil = null;
  if (navigator.onLine) {
    const r = await sb.from('profils').select('*').eq('id', uid).maybeSingle();
    profil = r.data;
    if (!r.error && (!profil || !profil.actif)) { await sb.auth.signOut(); return renderLogin("Ce compte n'est pas activé. Demandez au super utilisateur."); }
  }
  if (!profil) profil = (store('sdj-cache-' + uid)?.profils || []).find(p => p.id === uid);
  if (!profil) return renderLogin('Connectez-vous une première fois avec internet.');
  me = profil;
  db = store(cacheKey()) || vide();
  outbox = store(outKey()) || [];
  $('#who').innerHTML = `${esc(me.nom)} · <a href="#" id="out" style="color:inherit">sortir</a>`;
  $('#out').onclick = async e => { e.preventDefault(); if (outbox.length) return msg(`${outbox.length} saisie(s) pas encore envoyée(s). Attendez d'avoir du réseau avant de sortir.`); await sb.auth.signOut(); me = null; view = null; db = vide(); renderLogin(); };
  const v = VIEWS[me.role]; view = v.some(x => x[0] === view) ? view : v[0][0];
  $('#nav').hidden = false;
  render(); etatReseau();
  ecouter();
  if (outbox.length) envoyer(); else charger();
}
let canal = null, relance = null;
function ecouter() {
  if (canal) sb.removeChannel(canal);
  canal = sb.channel('salle');
  ['parties', 'depenses', 'caisses', 'postes'].forEach(t => canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => { clearTimeout(relance); relance = setTimeout(charger, 800); }));
  canal.subscribe();
}

/* ===== Navigation ===== */
const VIEWS = {
  gerant: [['postes', 'Postes'], ['depense', 'Dépense'], ['caisse', 'Caisse du soir'], ['jour', 'Mes saisies']],
  patron: [['direct', 'En direct'], ['bilans', 'Bilans'], ['caisses', 'Contrôle caisse'], ['dettes', 'Dettes'], ['depenses', 'Dépenses']],
  admin: [['direct', 'En direct'], ['postes', 'Postes'], ['bilans', 'Bilans'], ['caisses', 'Contrôle caisse'], ['dettes', 'Dettes'], ['depenses', 'Dépenses'], ['reglages', 'Réglages']]
};
function render() {
  if (!me) return;
  $('#nav').innerHTML = VIEWS[me.role].map(([k, l]) => `<button class="${k === view ? 'on' : ''}" data-go="${k}">${l}</button>`).join('');
  $('#app').innerHTML = (R[view] || (() => ''))();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-go]'); if (b) { view = b.dataset.go; render(); return; }
  const a = e.target.closest('[data-act]'); if (a && ACT[a.dataset.act]) ACT[a.dataset.act](a.dataset, a);
});
document.addEventListener('change', e => { const a = e.target.closest('[data-chg]'); if (a && CHG[a.dataset.chg]) CHG[a.dataset.chg](a.dataset, a.value); });

/* ===== Calculs ===== */
function attenduJour(k) {
  const rec = valides().filter(p => dayKey(p.debut) === k).reduce((s, p) => s + p.prix, 0);
  const dep = db.depenses.filter(d => d.caisse && !d.annulee && dayKey(d.t) === k).reduce((s, d) => s + toFC(d.montant, d.devise), 0);
  const emp = db.dettes.filter(d => d.caisse && dayKey(d.t) === k).reduce((s, d) => s + (d.type === 'emprunt' ? -d.montant : d.type === 'remboursement' ? d.montant : 0), 0);
  return { rec, dep, emp, att: rec - dep + emp };
}
function bornes(per) {
  const n = new Date(); let a, b;
  if (per === 'semaine') { a = new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7)); b = new Date(a); b.setDate(a.getDate() + 7); }
  else if (per === 'mois') { a = new Date(n.getFullYear(), n.getMonth(), 1); b = new Date(n.getFullYear(), n.getMonth() + 1, 1); }
  else if (per === 'trimestre') { const q = Math.floor(n.getMonth() / 3) * 3; a = new Date(n.getFullYear(), q, 1); b = new Date(n.getFullYear(), q + 3, 1); }
  else { a = new Date(n.getFullYear(), 0, 1); b = new Date(n.getFullYear() + 1, 0, 1); }
  return [a.getTime(), b.getTime()];
}

/* ===== Écrans ===== */
const R = {}, ACT = {}, CHG = {};
const listeForfaits = (p, act) => db.forfaits.filter(f => f.console === p.console).map(f => `<button data-act="${act}" data-p="${p.id}" data-f="${f.id}"><span>${esc(f.jeu)} · ${esc(f.label)}</span><b>${fc(f.prix)}</b></button>`).join('');

R.postes = () => {
  const now = Date.now();
  if (!db.postes.length) return `<div class="card"><p class="muted">Chargement des postes… Il faut internet la première fois.</p></div>`;
  return `<div class="grid">${db.postes.map(p => {
    const a = actives().find(x => x.posteId === p.id);
    if (p.etat === 'panne') return `<div class="card poste panne"><h3>${esc(p.nom)}</h3><span class="tag">En panne</span></div>`;
    if (a) {
      const f = forfait(a.forfaitId); const fin = a.debut + (f?.minutes || 0) * 60000; const reste = fin - now;
      return `<div class="card poste busy"><h3>${esc(p.nom)}</h3><div class="muted">${esc(f?.jeu)} · ${esc(f?.label)} · ${fc(a.prix)}</div>
      <div class="timer ${reste < 0 ? 'late' : ''}" data-end="${fin}">${mmss(reste)}</div>
      <div class="muted">Début ${hm(a.debut)}</div>
      <div class="row" style="margin-top:8px"><button data-act="rajout" data-id="${a.id}">+ Rajouter</button><button class="pri" data-act="terminer" data-id="${a.id}">Terminer</button></div></div>`;
    }
    return `<div class="card poste"><h3>${esc(p.nom)}</h3><div class="muted">Libre</div><div class="forfaits">${listeForfaits(p, 'demarrer')}</div></div>`;
  }).join('')}</div>`;
};
function nouvellePartie(pid, fid) {
  const f = forfait(fid), id = newId(), t = Date.now();
  db.parties.push({ id, posteId: pid, forfaitId: fid, prix: f.prix, debut: t, fin: null, parId: me.id });
  ecrire('parties', 'insert', id, { id, poste_id: pid, forfait_id: fid, prix: f.prix, debut: iso(t) });
}
function finir(id) {
  const a = db.parties.find(x => x.id === id); if (!a || a.fin) return;
  a.fin = Date.now(); ecrire('parties', 'update', id, { fin: iso(a.fin) });
}
ACT.demarrer = d => {
  const f = forfait(d.f), p = poste(d.p);
  box(`<h2>Démarrer ${esc(p.nom)}</h2><p>${esc(f.jeu)} · ${esc(f.label)}<br><b>Encaisser ${fc(f.prix)}</b></p>
  <div class="row"><button data-close>Annuler</button><button class="pri" data-act="go" data-p="${p.id}" data-f="${f.id}">Argent reçu, démarrer</button></div>`);
};
ACT.go = d => { dlg.close(); nouvellePartie(d.p, d.f); render(); };
ACT.terminer = d => { finir(d.id); render(); };
ACT.rajout = d => {
  const a = db.parties.find(x => x.id === d.id); const p = poste(a.posteId);
  box(`<h2>Rajout sur ${esc(p.nom)}</h2><p class="muted">La partie en cours se termine et une nouvelle commence.</p><div class="forfaits">${listeForfaits(p, 'rajoutGo').replaceAll('data-p=', `data-old="${a.id}" data-p=`)}</div><div class="row" style="margin-top:10px"><button data-close>Fermer</button></div>`);
};
ACT.rajoutGo = d => { dlg.close(); finir(d.old); nouvellePartie(d.p, d.f); render(); };

R.depense = () => `<form class="card" id="fdep"><h2>Nouvelle dépense</h2>
  <label for="dl">Pour quoi ?</label><input id="dl" placeholder="Ex. manette PS3, crédit, nettoyage">
  <div class="row"><div><label for="dm">Montant</label><input id="dm" type="number" inputmode="numeric" min="0"></div>
  <div><label for="dd">Devise</label><select id="dd"><option>FC</option><option>USD</option></select></div></div>
  <label for="dc">Payée avec l'argent de la caisse ?</label><select id="dc"><option value="1">Oui, sortie de la caisse</option><option value="0">Non, payée par un propriétaire</option></select>
  <div style="margin-top:14px"><button class="pri" data-act="addDep" type="button">Enregistrer</button></div></form>`;
ACT.addDep = () => {
  const l = $('#dl').value.trim(), m = +$('#dm').value; if (!l || !(m > 0)) return msg('Indiquez le motif et le montant.');
  const id = newId(), t = Date.now(), dev = $('#dd').value, caisse = $('#dc').value === '1';
  db.depenses.push({ id, t, libelle: l, montant: m, devise: dev, caisse, parId: me.id });
  ecrire('depenses', 'insert', id, { id, libelle: l, montant: m, devise: dev, de_la_caisse: caisse, le: iso(t) });
  msg('Dépense enregistrée.'); render();
};

R.caisse = () => {
  const k = dayKey(Date.now()); const deja = db.caisses.find(c => c.jour === k);
  if (deja) return `<div class="card"><h2>Caisse du ${dfr(Date.now())}</h2><p>Déclarée à ${hm(deja.t)} : <b>${fc(deja.declare)}</b>.</p><p class="muted">Une seule déclaration par jour. Pour corriger, demandez au super utilisateur.</p></div>`;
  const n = actives().length;
  return `<div class="card"><h2>Caisse du soir</h2><p class="muted">Comptez l'argent présent dans la caisse et saisissez le total.</p>
  ${n ? `<p class="neg">${n} partie(s) encore en cours. Terminez-les d'abord.</p>` : ''}
  <label for="cm">Argent compté (FC)</label><input id="cm" type="number" inputmode="numeric" min="0">
  <div style="margin-top:14px"><button class="pri" ${n ? 'disabled' : ''} data-act="declCaisse">Déclarer la caisse</button></div></div>`;
};
ACT.declCaisse = () => {
  const v = $('#cm').value, m = +v; if (v === '' || !(m >= 0)) return msg('Saisissez le montant compté.');
  const k = dayKey(Date.now()), id = newId(), t = Date.now();
  db.caisses.push({ id, jour: k, t, declare: m, parId: me.id });
  ecrire('caisses', 'insert', id, { id, jour: k, declare: m, le: iso(t) }); render();
};

R.jour = () => {
  const k = dayKey(Date.now()); const ps = db.parties.filter(p => dayKey(p.debut) === k).reverse();
  return `<div class="card"><h2>Parties d'aujourd'hui (${ps.length})</h2><div class="scroll"><table><tr><th>Heure</th><th>Poste</th><th>Forfait</th><th class="n">Prix</th></tr>
  ${ps.map(p => { const f = forfait(p.forfaitId); return `<tr><td>${hm(p.debut)}</td><td>${esc(poste(p.posteId)?.nom)}</td><td>${esc(f?.jeu)} · ${esc(f?.label)}${p.annulee ? ' <span class="tag">annulée</span>' : ''}${p.demandeAnnul && !p.annulee ? ' <span class="tag">annulation demandée</span>' : ''}</td><td class="n">${fc(p.prix)}</td></tr>`; }).join('')}</table></div>
  <p class="muted">Erreur de saisie ? <button data-act="demAnnul">Demander une annulation</button></p></div>`;
};
ACT.demAnnul = () => {
  const k = dayKey(Date.now()); const ps = db.parties.filter(p => dayKey(p.debut) === k && !p.annulee && !p.demandeAnnul).reverse();
  if (!ps.length) return msg('Aucune partie à annuler aujourd\'hui.');
  box(`<h2>Demander une annulation</h2><label for="ap">Partie</label><select id="ap">${ps.map(p => `<option value="${p.id}">${hm(p.debut)} · ${esc(poste(p.posteId)?.nom)} · ${fc(p.prix)}</option>`).join('')}</select><label for="am">Motif</label><input id="am"><div class="row" style="margin-top:12px"><button data-close>Fermer</button><button class="pri" data-act="demAnnulGo">Envoyer</button></div>`);
};
ACT.demAnnulGo = () => {
  const p = db.parties.find(x => x.id === $('#ap').value); if (!p) return;
  p.demandeAnnul = $('#am').value.trim() || 'sans motif';
  ecrire('parties', 'update', p.id, { demande_annulation: p.demandeAnnul }); dlg.close(); render();
};

R.direct = () => {
  const k = dayKey(Date.now()); const j = attenduJour(k); const now = Date.now();
  const occ = actives(); const dem = db.parties.filter(p => p.demandeAnnul && !p.annulee && !p.refus);
  const ps = db.parties.filter(p => dayKey(p.debut) === k);
  return `<div class="kpis">
   <div class="card kpi"><div class="l">Recette du jour</div><div class="v">${fc(j.rec)}</div></div>
   <div class="card kpi"><div class="l">Parties du jour</div><div class="v">${ps.filter(p => !p.annulee).length}</div></div>
   <div class="card kpi"><div class="l">Postes occupés</div><div class="v">${occ.length} / ${db.postes.filter(p => p.etat === 'ok').length}</div></div>
   <div class="card kpi"><div class="l">Caisse attendue</div><div class="v">${fc(j.att)}</div></div></div>
  ${dem.length && me.role === 'admin' ? `<div class="card"><h2>Demandes d'annulation</h2>${dem.map(p => `<div class="row" style="margin-bottom:6px"><span>${dfr(p.debut)} ${hm(p.debut)} · ${esc(poste(p.posteId)?.nom)} · ${fc(p.prix)} · « ${esc(p.demandeAnnul)} »</span><button data-act="annul" data-id="${p.id}" data-ok="1">Accepter</button><button data-act="annul" data-id="${p.id}">Refuser</button></div>`).join('')}</div>` : ''}
  <div class="card"><h2>Salle en direct</h2><div class="scroll"><table>${db.postes.map(p => {
    const a = occ.find(x => x.posteId === p.id); const f = a && forfait(a.forfaitId); const fin = a ? a.debut + (f?.minutes || 0) * 60000 : 0;
    return `<tr><td>${esc(p.nom)}</td><td>${p.etat === 'panne' ? '<span class="tag">En panne</span>' : a ? `${esc(f?.jeu)} · ${esc(f?.label)} depuis ${hm(a.debut)}` : '<span class="muted">Libre</span>'}</td><td class="n">${a ? `<span class="${fin < now ? 'late' : ''}" data-end="${fin}">${mmss(fin - now)}</span>` : ''}</td></tr>`;
  }).join('')}</table></div></div>
  <div class="card"><h2>Dernières parties</h2><div class="scroll"><table><tr><th>Heure</th><th>Poste</th><th>Forfait</th><th>Par</th><th class="n">Prix</th></tr>
  ${ps.slice(-15).reverse().map(p => { const f = forfait(p.forfaitId); return `<tr><td>${hm(p.debut)}</td><td>${esc(poste(p.posteId)?.nom)}</td><td>${esc(f?.jeu)} · ${esc(f?.label)}${p.annulee ? ' <span class="tag">annulée</span>' : ''}</td><td>${esc(nom(p.parId))}</td><td class="n">${fc(p.prix)}</td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">Aucune partie aujourd\'hui.</td></tr>'}</table></div></div>`;
};
ACT.annul = d => {
  const p = db.parties.find(x => x.id === d.id); if (!p) return;
  if (d.ok) { p.annulee = true; ecrire('parties', 'update', p.id, { annulee: true }); }
  else { p.refus = true; ecrire('parties', 'update', p.id, { refusee: true }); }
  render();
};

R.bilans = () => {
  const [a, b] = bornes(periode); const ps = valides().filter(p => p.debut >= a && p.debut < b);
  const rec = ps.reduce((s, p) => s + p.prix, 0);
  const dep = db.depenses.filter(d => !d.annulee && d.t >= a && d.t < b).reduce((s, d) => s + toFC(d.montant, d.devise), 0);
  const mois = { semaine: 7 / 30, mois: 1, trimestre: 3, annee: 12 }[periode];
  const fixes = db.charges.reduce((s, c) => s + toFC(+c.montant, c.devise), 0) * mois;
  const res = rec - dep - fixes;
  const par = {}; ps.forEach(p => { const f = forfait(p.forfaitId); const k = (f?.console || '?') + ' · ' + (f?.jeu || 'ancien tarif'); par[k] = (par[k] || 0) + p.prix; });
  const max = Math.max(1, ...Object.values(par));
  const jours = {}; ps.forEach(p => { const k = dayKey(p.debut); jours[k] = (jours[k] || 0) + p.prix; });
  return `<div class="row" style="margin-bottom:12px">${['semaine', 'mois', 'trimestre', 'annee'].map(k => `<button class="${k === periode ? 'on' : ''}" data-act="periode" data-k="${k}">${{ semaine: 'Semaine', mois: 'Mois', trimestre: 'Trimestre', annee: 'Année' }[k]}</button>`).join('')}</div>
  <p class="muted">Du ${new Date(a).toLocaleDateString('fr-FR')} au ${new Date(b - 1).toLocaleDateString('fr-FR')}</p>
  <div class="kpis">
   <div class="card kpi"><div class="l">Recettes</div><div class="v">${fc(rec)}</div></div>
   <div class="card kpi"><div class="l">Dépenses saisies</div><div class="v">${fc(dep)}</div></div>
   <div class="card kpi"><div class="l">Charges fixes</div><div class="v">${fc(fixes)}</div></div>
   <div class="card kpi"><div class="l">${res >= 0 ? 'Gain' : 'Perte'}</div><div class="v ${res >= 0 ? 'pos' : 'neg'}">${fc(res)}</div></div></div>
  <div class="card"><h2>Recettes par console et jeu</h2>${Object.entries(par).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<div style="margin-bottom:8px"><div class="row"><span>${esc(k)}</span><span style="text-align:right">${fc(v)}</span></div><div class="bar" style="width:${v / max * 100}%"></div></div>`).join('') || '<p class="muted">Aucune partie sur la période.</p>'}</div>
  <div class="card"><h2>Recettes par jour</h2><div class="scroll"><table><tr><th>Jour</th><th class="n">Recette</th></tr>${Object.entries(jours).sort().reverse().map(([k, v]) => `<tr><td>${new Date(k + 'T12:00').toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' })}</td><td class="n">${fc(v)}</td></tr>`).join('')}</table></div>
  <p class="muted">Charges fixes par mois : ${db.charges.map(c => `${esc(c.libelle)} ${c.devise === 'USD' ? c.montant + ' $' : fc(c.montant)}`).join(', ')}, au taux de ${db.tauxUSD} FC pour 1 $, ramenées à la période.</p></div>`;
};
ACT.periode = d => { periode = d.k; render(); };

R.caisses = () => {
  const lignes = db.caisses.slice().reverse().map(c => { const att = attenduJour(c.jour).att; return { c, att, e: c.declare - att }; });
  return `<div class="card"><h2>Contrôle de caisse</h2><p class="muted">Écart = argent déclaré moins argent attendu d'après les parties, les dépenses payées par la caisse et les emprunts du jour.</p><div class="scroll"><table><tr><th>Jour</th><th>Par</th><th class="n">Attendu</th><th class="n">Déclaré</th><th class="n">Écart</th></tr>
  ${lignes.map(({ c, att, e }) => `<tr><td>${new Date(c.jour + 'T12:00').toLocaleDateString('fr-FR')}</td><td>${esc(nom(c.parId))}</td><td class="n">${fc(att)}</td><td class="n">${fc(c.declare)}</td><td class="n ${e < 0 ? 'neg' : e > 0 ? 'pos' : ''}">${e > 0 ? '+' : ''}${fc(e)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucune caisse déclarée.</td></tr>'}</table></div>
  <p class="muted">Total des écarts : <b>${fc(lignes.reduce((s, l) => s + l.e, 0))}</b></p></div>`;
};

R.dettes = () => {
  const prop = db.profils.filter(u => u.role !== 'gerant');
  const solde = id => db.dettes.filter(d => d.proprioId === id).reduce((s, d) => s + (d.type === 'remboursement' ? -d.montant : d.montant), 0);
  return `<div class="card"><h2>Dettes des propriétaires</h2><table><tr><th>Propriétaire</th><th class="n">Reste dû</th></tr>${prop.map(u => `<tr><td>${esc(u.nom)}</td><td class="n ${solde(u.id) > 0 ? 'neg' : ''}">${fc(solde(u.id))}</td></tr>`).join('')}</table>
  <p class="muted">Total dû à la salle : <b>${fc(prop.reduce((s, u) => s + solde(u.id), 0))}</b></p></div>
  <div class="card"><h2>Nouveau mouvement</h2>
   <label for="xp">Propriétaire</label><select id="xp">${prop.map(u => `<option value="${u.id}" ${u.id === me.id ? 'selected' : ''}>${esc(u.nom)}</option>`).join('')}</select>
   <div class="row"><div><label for="xt">Type</label><select id="xt"><option value="emprunt">Emprunt</option><option value="remboursement">Remboursement</option><option value="depart">Dette de départ</option></select></div>
   <div><label for="xm">Montant (FC)</label><input id="xm" type="number" min="0" inputmode="numeric"></div></div>
   <label for="xc">Argent pris ou rendu dans la caisse aujourd'hui ?</label><select id="xc"><option value="1">Oui</option><option value="0">Non</option></select>
   <div style="margin-top:14px"><button class="pri" data-act="addDette">Enregistrer</button></div></div>
  <div class="card"><h2>Historique</h2><div class="scroll"><table><tr><th>Date</th><th>Propriétaire</th><th>Mouvement</th><th class="n">Montant</th></tr>${db.dettes.slice().reverse().map(d => `<tr><td>${dfr(d.t)}</td><td>${esc(nom(d.proprioId))}</td><td>${{ emprunt: 'Emprunt', remboursement: 'Remboursement', depart: 'Dette de départ' }[d.type]}</td><td class="n">${fc(d.montant)}</td></tr>`).join('')}</table></div></div>`;
};
ACT.addDette = () => {
  const m = +$('#xm').value; if (!(m > 0)) return msg('Saisissez un montant.');
  const t = $('#xt').value, id = newId(), now = Date.now(), caisse = t !== 'depart' && $('#xc').value === '1', pid = $('#xp').value;
  db.dettes.push({ id, t: now, proprioId: pid, type: t, montant: m, caisse, parId: me.id });
  ecrire('dettes', 'insert', id, { id, proprietaire: pid, type: t, montant: m, de_la_caisse: caisse, le: iso(now) }); render();
};

R.depenses = () => R.depense() + `<div class="card"><h2>Toutes les dépenses</h2><div class="scroll"><table><tr><th>Date</th><th>Motif</th><th>Par</th><th class="n">Montant</th></tr>${db.depenses.slice().reverse().map(d => `<tr><td>${dfr(d.t)}</td><td>${esc(d.libelle)}${d.caisse ? ' <span class="tag">caisse</span>' : ''}</td><td>${esc(nom(d.parId))}</td><td class="n">${d.devise === 'USD' ? d.montant + ' $' : fc(d.montant)}</td></tr>`).join('')}</table></div></div>`;

/* ===== Réglages (super utilisateur) ===== */
R.reglages = () => `<div class="card"><h2>Tarifs</h2><div class="scroll"><table><tr><th>Console</th><th>Jeu</th><th>Forfait</th><th class="n">Minutes</th><th class="n">Prix FC</th><th></th></tr>
 ${db.forfaits.map(f => `<tr><td>${esc(f.console)}</td><td>${esc(f.jeu)}</td><td>${esc(f.label)}</td><td class="n"><input style="width:70px" type="number" value="${f.minutes}" data-chg="forfait" data-id="${f.id}" data-k="minutes"></td><td class="n"><input style="width:90px" type="number" value="${f.prix}" data-chg="forfait" data-id="${f.id}" data-k="prix"></td><td><button class="dang" data-act="delF" data-id="${f.id}">Retirer</button></td></tr>`).join('')}</table></div>
 <div class="row" style="margin-top:10px"><select id="nc"><option>PS4</option><option>PS3</option></select><input id="nj" placeholder="Jeu"><input id="nl" placeholder="Forfait"><input id="nmi" type="number" placeholder="Min"><input id="np" type="number" placeholder="Prix"><button data-act="addF">Ajouter</button></div></div>
 <div class="card"><h2>Postes</h2>${db.postes.map(p => `<div class="row" style="margin-bottom:6px"><span>${esc(p.nom)}</span><select data-chg="poste" data-id="${p.id}"><option value="ok" ${p.etat === 'ok' ? 'selected' : ''}>Marche</option><option value="panne" ${p.etat === 'panne' ? 'selected' : ''}>En panne</option></select></div>`).join('')}</div>
 <div class="card"><h2>Charges et taux</h2><label>Taux : 1 $ = ? FC</label><input type="number" value="${db.tauxUSD}" data-chg="taux">
 ${db.charges.map(c => `<label>${esc(c.libelle)} par mois (${c.devise})</label><input type="number" value="${c.montant}" data-chg="charge" data-id="${c.id}">`).join('')}</div>
 <div class="card"><h2>Comptes</h2><div class="scroll"><table><tr><th>Nom</th><th>Rôle</th><th>Actif</th></tr>${db.profils.map(u => `<tr><td>${esc(u.nom)}</td><td>${roleName(u.role)}</td><td>${u.id === me.id ? 'Oui' : `<select data-chg="actif" data-id="${u.id}"><option value="1" ${u.actif ? 'selected' : ''}>Oui</option><option value="0" ${!u.actif ? 'selected' : ''}>Bloqué</option></select>`}</td></tr>`).join('')}</table></div>
 <h2 style="margin-top:16px">Nouveau compte</h2>
 <div class="row"><div><label for="un">Nom</label><input id="un" placeholder="ex. Patrick"></div><div><label for="ur">Rôle</label><select id="ur"><option value="patron">Patron</option><option value="gerant">Gérant</option></select></div></div>
 <div class="row"><div><label for="ui">Identifiant</label><input id="ui" autocapitalize="none" placeholder="ex. patrick"></div><div><label for="up">Mot de passe (6 min.)</label><input id="up" type="text"></div></div>
 <div style="margin-top:12px"><button class="pri" data-act="addU">Créer le compte</button></div></div>`;
async function maj(table, id, data) { if (!navigator.onLine) return msg('Les réglages demandent une connexion internet.'); const r = await sb.from(table).update(data).eq('id', id); if (r.error) msg('Refusé : ' + r.error.message); charger(); }
CHG.forfait = (d, v) => maj('forfaits', d.id, { [d.k === 'minutes' ? 'minutes' : 'prix']: +v });
CHG.poste = (d, v) => maj('postes', d.id, { etat: v });
CHG.charge = (d, v) => maj('charges', d.id, { montant: +v });
CHG.taux = (d, v) => maj('reglages', 1, { taux_usd: +v });
CHG.actif = (d, v) => maj('profils', d.id, { actif: v === '1' });
ACT.delF = d => maj('forfaits', d.id, { actif: false });
ACT.addF = async () => {
  const f = { console: $('#nc').value, jeu: $('#nj').value.trim(), libelle: $('#nl').value.trim(), minutes: +$('#nmi').value, prix: +$('#np').value };
  if (!f.jeu || !f.libelle || !(f.minutes > 0) || !(f.prix > 0)) return msg('Remplissez le jeu, le forfait, les minutes et le prix.');
  const r = await sb.from('forfaits').insert(f); if (r.error) return msg('Refusé : ' + r.error.message); charger();
};
ACT.addU = async () => {
  const n = $('#un').value.trim(), role = $('#ur').value, ident = $('#ui').value.trim(), pw = $('#up').value;
  if (!n || !ident || pw.length < 6) return msg('Indiquez un nom, un identifiant et un mot de passe de 6 caractères minimum.');
  if (!navigator.onLine) return msg('Il faut internet pour créer un compte.');
  // Client séparé : l'inscription du nouveau compte ne doit pas déconnecter le super utilisateur
  const tmp = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: false, autoRefreshToken: false, storageKey: 'sdj-tmp' } });
  const { data, error } = await tmp.auth.signUp({ email: email(ident), password: pw });
  if (error || !data.user) return msg('Création impossible : ' + (error?.message || 'inconnu'));
  const r = await sb.from('profils').insert({ id: data.user.id, nom: n, role });
  if (r.error) return msg('Compte créé mais profil refusé : ' + r.error.message);
  msg(`Compte créé. Identifiant : ${ident} · mot de passe : ${pw}`); charger();
};

/* Minuteurs */
setInterval(() => { const now = Date.now(); document.querySelectorAll('[data-end]').forEach(el => { const r = +el.dataset.end - now; el.textContent = mmss(r); el.classList.toggle('late', r < 0); }); }, 1000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
etatReseau();
demarrer();
}
