// Daily data update for Leiloa-mos (runs in GitHub Actions, or locally: `node scripts/update-data.mjs`).
// 1 call gets every open auction (with coordinates and current bid) from e-leiloes.pt.
// Details (description, photos, dates) are fetched only for auctions we have not seen before.
// Auctions that are no longer listed (ended / cancelled) are dropped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = 'https://www.e-leiloes.pt/api/';
const OUT = new URL('../data/leiloamos.json', import.meta.url);
const HOME = { lat: 41.512864, lon: -8.779802 }; // distances are measured from here
const CONCURRENCY = 4;

const get = async (path, tries = 3) => {
	for (let i = 1; ; i++) {
		try {
			const res = await fetch(API + path, { headers: { 'User-Agent': 'Mozilla/5.0 leiloa-mos' } });
			if (!res.ok) throw new Error(`${res.status} ${path}`);
			return await res.json();
		} catch (err) {
			if (i >= tries) throw err;
			await new Promise((r) => setTimeout(r, 2000 * i));
		}
	}
};

// "Needs login details": an inheritance share where the public text is too short to say what is in it.
const needsLogin = (e) =>
	/heran|hereditári|quinh/i.test(`${e.title} ${e.subType} ${e.description}`) && e.notes.length < 80 && e.description.length < 600;

const km = (lat, lon) => {
	if (!lat || !lon) return null;
	const rad = (x) => (x * Math.PI) / 180;
	const a =
		Math.sin(rad(lat - HOME.lat) / 2) ** 2 +
		Math.cos(rad(HOME.lat)) * Math.cos(rad(lat)) * Math.sin(rad(lon - HOME.lon) / 2) ** 2;
	return Math.round(2 * 6371 * Math.asin(Math.sqrt(a)));
};

const num = (x) => (x === '' || x == null || isNaN(+x) ? null : +x);

const fromDetail = (it) => ({
	id: it.referencia,
	title: it.titulo,
	type: it.tipo,
	subType: [it.subtipo, it.tipologia].filter((s) => s && s !== 'não aplicável').join(' · '),
	place: [it.moradaConcelho, it.moradaDistrito].filter(Boolean).join(', '),
	start: it.dataInicio,
	end: it.dataFim,
	bid: it.lanceAtual,
	base: it.valorBase,
	min: it.valorMinimo,
	description: (it.descricao || '').trim(),
	notes: (it.observacoes || '').trim(), // extra text, e.g. the list of assets in an inheritance
	images: (it.fotos || []).map((f) => API + f.image),
	address: [[it.morada, it.moradaNumero, it.moradaAndar].filter(Boolean).join(' '), it.moradaCP, it.moradaConcelho].filter(Boolean).join(', '),
	lat: num(it.coordenadasLAT),
	lon: num(it.coordenadasLON),
});

const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : [];
const known = new Map((Array.isArray(old) ? old : []).filter((e) => e.type).map((e) => [e.id, e]));

const params = encodeURIComponent(JSON.stringify({ first: 0, rows: 100000, filters: {} }));
const open = (await get(`EventosMapa/?tableParams=${params}`)).list;
if (!open?.length) throw new Error('No auctions returned; keeping the old file.');
console.log(`Open auctions: ${open.length}, already known: ${open.filter((o) => known.has(o.referencia)).length}`);

const now = new Date().toISOString();
const result = [];
let failed = 0;
const queue = [...open];
await Promise.all(
	Array.from({ length: CONCURRENCY }, async () => {
		for (let o; (o = queue.shift()); ) {
			let entry = known.get(o.referencia);
			if (!entry || entry.notes === undefined || (entry.address === undefined && (entry.type === 'Imóvel' || entry.type === 'Direito'))) { // new, or saved before the "notes"/"address" fields existed
				try {
					entry = { ...fromDetail((await get(`Eventos/${o.referencia}/`)).item), firstSeen: entry?.firstSeen || now, ...(entry?.extra && { extra: entry.extra }) };
				} catch (err) {
					failed++;
					console.warn('Skip', o.referencia, err.message);
					continue;
				}
			}
			entry.bid = o.lanceAtual ?? entry.bid;
			entry.lat = num(o.coordenadasLAT) ?? entry.lat;
			entry.lon = num(o.coordenadasLON) ?? entry.lon;
			entry.distance = km(entry.lat, entry.lon);
			if (needsLogin(entry) && !entry.extra) entry.needsLogin = true;
			else delete entry.needsLogin; // entry.extra = facts read from the login-only documents (kept by this script, written by the enrich step)
			result.push(entry);
		}
	})
);

if (failed > open.length / 2) throw new Error(`Too many failures (${failed}); keeping the old file.`);
result.sort((a, b) => (a.end < b.end ? -1 : 1));
writeFileSync(OUT, JSON.stringify(result));
console.log(`Saved ${result.length} auctions (${failed} failed).`);
