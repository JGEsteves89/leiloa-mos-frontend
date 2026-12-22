import 'bootstrap/dist/css/bootstrap.min.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from 'react-bootstrap';
import './App.css';

const DATA_URL = process.env.REACT_APP_DATA_URL || 'https://raw.githubusercontent.com/JGEsteves89/leiloa-mos-frontend/main/data/leiloamos.json';
const SEL_URL = DATA_URL.replace('leiloamos.json', 'selected.json');
const PAGE = 20;

type Pick = {
	id: string;
	added: string;
	nota: number;
	vale: boolean;
	porque: string;
	conteudo: string;
	valor2m: number | null;
	mercado: { modelo?: string; min?: number; tipico?: number; max?: number; fonte?: string } | null;
	risco: string;
	loginPending: boolean;
};

type Auction = {
	id: string;
	title: string;
	type: string;
	subType: string;
	place: string;
	start: string;
	end: string;
	bid: number;
	base: number;
	min: number;
	description: string;
	notes?: string;
	needsLogin?: boolean;
	address?: string;
	extra?: {
		read: string;
		docs: string[];
		facts: string[];
		what?: string;
		buyingFacts?: string[];
		props?: { label: string; maps: string }[];
		address?: string;
		maps?: string;
	};
	images: string[];
	distance: number | null;
	lat?: number | null;
	lon?: number | null;
	firstSeen: string;
};

const TYPES: { [type: string]: string } = {
	Imóvel: '🏠 Casas',
	Veículo: '🚗 Carros',
	Equipamento: '🔩 Equipamento',
	Máquina: '🖨 Máquinas',
	Mobiliário: '🛋 Móveis',
	Direito: '⚖️ Direitos',
};
const typeLabel = (t: string) => TYPES[t] || '📦 ' + t;

const SORTS: { [key: string]: [string, (a: Auction, b: Auction) => number] } = {
	end: ['Acaba primeiro', (a, b) => a.end.localeCompare(b.end)],
	new: ['Mais recentes', (a, b) => b.firstSeen.localeCompare(a.firstSeen) || b.start.localeCompare(a.start)],
	price: ['Mais baratos', (a, b) => price(a) - price(b)],
	near: ['Mais perto', (a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9)],
};
const DISTANCES = [10, 25, 50, 100, 200, 0]; // 0 = all

const euro = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const price = (a: Auction) => (a.bid > 0 ? a.bid : a.base);
const norm = (s: string) =>
	(s || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase();

// Dates from e-leiloes are Portugal local time without a zone; good enough to compare as local time.
function endsIn(end: string) {
	const ms = new Date(end).getTime() - Date.now();
	const date = new Date(end).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short' });
	if (ms < 0) return 'Terminado';
	const h = Math.floor(ms / 3600000);
	if (h < 24) return `Termina hoje (${new Date(end).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })})`;
	const d = Math.round(h / 24);
	return `Termina em ${d} dia${d > 1 ? 's' : ''} (${date})`;
}

// Filters live in the address (#t=Imóvel&km=50&s=end&q=casa) so reload and sharing keep them.
type Filters = { t: string; km: number; s: string; q: string; sel: boolean };
function readFilters(): Filters {
	const p = new URLSearchParams(window.location.hash.slice(1));
	return {
		t: p.get('t') || '',
		km: p.has('km') ? +p.get('km')! : 50,
		s: SORTS[p.get('s') || ''] ? p.get('s')! : 'end',
		q: p.get('q') || '',
		sel: p.get('sel') === '1',
	};
}

const mapsLink = (a: Auction) =>
	a.extra?.maps ||
	(a.lat != null && a.lon != null
		? `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lon}`
		: a.address
			? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.address)}`
			: '');

function Photos({ images, onOpen }: { images: string[]; onOpen: (i: number) => void }) {
	if (!images.length) return <div className="no-photo">Sem fotos</div>;
	return (
		<div className="photos">
			{images.map((src, i) => (
				<img key={src} src={src} alt={`Foto ${i + 1}`} loading="lazy" onClick={() => onOpen(i)} />
			))}
		</div>
	);
}

function AuctionCard({ a, pick, onOpenPhoto }: { a: Auction; pick?: Pick; onOpenPhoto: (images: string[], i: number) => void }) {
	const [open, setOpen] = useState(false);
	return (
		<article className="auction">
			<Photos images={a.images} onOpen={(i) => onOpenPhoto(a.images, i)} />
			<div className="auction-body">
				<div className="auction-type">
					{typeLabel(a.type)}
					{a.subType && ' · ' + a.subType}
				</div>
				<h2>{a.title}</h2>
				<div className="price">
					{euro.format(price(a))} <small>{a.bid > 0 ? 'lance atual' : 'valor base'}</small>
				</div>
				<div className="meta">
					📍 {a.place || 'Sem local'}
					{a.distance != null && ` · ${a.distance} km`}
				</div>
				<div className="meta">⏰ {endsIn(a.end)}</div>
				{pick && (
					<div className="pick">
						{pick.vale && <strong>✅ Vale a pena: </strong>}
						{pick.porque}
						{pick.conteudo && <div>📦 {pick.conteudo}</div>}
						<div>
							💶 Mínimo aceite {euro.format(a.min)}
							{pick.mercado?.tipico
								? ` · 📊 mercado 2.ª mão ~${euro.format(pick.mercado.tipico)}${pick.mercado.min ? ` (${euro.format(pick.mercado.min)}–${euro.format(pick.mercado.max || 0)})` : ''}`
								: pick.valor2m
									? ` · 📊 2.ª mão ~${euro.format(pick.valor2m)} (estimativa)`
									: ''}
						</div>
						{pick.risco && <div>⚠️ {pick.risco}</div>}
						{pick.loginPending && <div>🔒 Detalhes por login: pendentes</div>}
					</div>
				)}
				<button className="more" onClick={() => setOpen(!open)} aria-expanded={open}>
					{open ? 'Ver menos ▲' : 'Ver mais ▼'}
				</button>
				{open && (
					<div className="details">
						<p className="text">{a.description || 'Sem descrição.'}</p>
						{a.notes && a.notes !== a.description && (
							<>
								<h3>Mais informação</h3>
								<p className="text">{a.notes}</p>
							</>
						)}
						{(a.type === 'Imóvel' || a.type === 'Direito') && mapsLink(a) && (
							<p className="where">
								📍 {a.extra?.address || a.address || a.place}{' '}
								<a href={mapsLink(a)} target="_blank" rel="noopener noreferrer">
									Ver no Google Maps ↗
								</a>
							</p>
						)}
						{a.extra && (
							<div className="extra">
								{(a.extra.what || a.extra.buyingFacts?.length) && (
									<>
										<h3>🧾 O que estás a comprar</h3>
										{a.extra.what && <p>{a.extra.what}</p>}
										<ul>
											{(a.extra.buyingFacts || []).map((f) => (
												<li key={f}>{f}</li>
											))}
										</ul>
									</>
								)}
								<h3>📄 Novo: lido dos documentos (só visíveis com login)</h3>
								<ul>
									{a.extra.facts.map((f) => (
										<li key={f}>{f}</li>
									))}
								</ul>
								{a.extra.props && a.extra.props.length > 0 && (
									<>
										<h3>🗺 Onde ficam os bens</h3>
										<ul>
											{a.extra.props.map((p) => (
												<li key={p.maps}>
													{p.label}{' '}
													<a href={p.maps} target="_blank" rel="noopener noreferrer">
														Google Maps ↗
													</a>
												</li>
											))}
										</ul>
									</>
								)}
								{a.extra.docs.length > 0 && <p className="docs">Documentos: {a.extra.docs.join(' · ')}. Para os abrir, entre no e-leiloes.pt.</p>}
							</div>
						)}
						{a.needsLogin && <p className="warn">⚠️ Faltam detalhes: a lista de bens só aparece depois de entrar no e-leiloes.pt.</p>}
						<p>
							Valor base {euro.format(a.base)} · Valor mínimo {euro.format(a.min)}
						</p>
						<a
							className="btn btn-primary btn-sm"
							href={`https://www.e-leiloes.pt/evento/${a.id}`}
							target="_blank"
							rel="noopener noreferrer">
							Abrir no e-leiloes.pt ↗
						</a>
					</div>
				)}
			</div>
		</article>
	);
}

function PhotoViewer({ images, index, onClose }: { images: string[]; index: number; onClose: () => void }) {
	const [current, setCurrent] = useState(index);
	// The phone "back" gesture closes the viewer instead of leaving the site.
	useEffect(() => {
		window.history.pushState({ viewer: true }, '');
		const onBack = () => onClose();
		window.addEventListener('popstate', onBack);
		return () => window.removeEventListener('popstate', onBack);
	}, [onClose]);
	return (
		<Modal show fullscreen onHide={() => window.history.back()} data-bs-theme="dark" className="viewer">
			<Modal.Header closeButton closeLabel="Fechar">
				<Modal.Title>
					Foto {current + 1} de {images.length}
				</Modal.Title>
			</Modal.Header>
			<Modal.Body>
				{/* Native swipe: a horizontal strip that snaps to one photo at a time. */}
				<div
					className="slides"
					ref={(el) => {
						if (el && !el.dataset.ready) {
							el.dataset.ready = '1';
							el.scrollLeft = index * el.clientWidth;
						}
					}}
					onScroll={(e) => setCurrent(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}>
					{images.map((src) => (
						<img key={src} src={src} alt="" />
					))}
				</div>
			</Modal.Body>
		</Modal>
	);
}

export default function App() {
	const [data, setData] = useState<Auction[] | null>(null);
	const [error, setError] = useState(false);
	const [filters, setFilters] = useState<Filters>(readFilters);
	const [shown, setShown] = useState(PAGE);
	const [picks, setPicks] = useState<Pick[] | null>(null);
	const [viewer, setViewer] = useState<{ images: string[]; index: number } | null>(null);
	const sentinel = useRef<HTMLDivElement>(null);

	const load = () => {
		setError(false);
		setData(null);
		fetch(DATA_URL, { cache: 'no-cache' })
			.then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
			.then((list: Auction[]) => setData(list))
			.catch(() => setError(true));
	};
	useEffect(load, []);
	useEffect(() => {
		fetch(SEL_URL, { cache: 'no-cache' })
			.then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
			.then((j: { items: Pick[] }) => setPicks(j.items))
			.catch(() => setPicks([]));
	}, []);

	const update = (change: Partial<Filters>) => {
		const next = { ...filters, ...change };
		setFilters(next);
		setShown(PAGE);
		window.scrollTo(0, 0);
		const p = new URLSearchParams({ t: next.t, km: '' + next.km, s: next.s, q: next.q, sel: next.sel ? '1' : '0' });
		window.history.replaceState(window.history.state, '', '#' + p.toString());
	};

	const open = useMemo(() => {
		const now = new Date().toISOString();
		return (data || []).filter((a) => a.end > now.slice(0, 19));
	}, [data]);

	const results = useMemo(() => {
		const q = norm(filters.q.trim());
		if (filters.sel) {
			const rank = new Map((picks || []).map((p, i) => [p.id, i]));
			return open
				.filter((a) => rank.has(a.id))
				.filter((a) => !filters.t || a.type === filters.t)
				.filter((a) => !q || norm(a.title + ' ' + a.place + ' ' + a.description).includes(q))
				.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
		}
		return open
			.filter((a) => !filters.t || a.type === filters.t)
			.filter((a) => !filters.km || (a.distance != null && a.distance <= filters.km))
			.filter((a) => !q || norm(a.title + ' ' + a.place + ' ' + a.description).includes(q))
			.sort(SORTS[filters.s][1]);
	}, [open, filters, picks]);

	const typeCounts = useMemo(() => {
		const counts: { [t: string]: number } = {};
		for (const a of open) if (!filters.km || (a.distance != null && a.distance <= filters.km)) counts[a.type] = (counts[a.type] || 0) + 1;
		return counts;
	}, [open, filters.km]);

	// Show 20 more cards when the end of the list comes into view.
	useEffect(() => {
		const el = sentinel.current;
		if (!el) return;
		const obs = new IntersectionObserver((e) => e[0].isIntersecting && setShown((n) => n + PAGE), { rootMargin: '600px' });
		obs.observe(el);
		return () => obs.disconnect();
	}, [results]);

	const closeViewer = useMemo(() => () => setViewer(null), []);

	return (
		<div className="app" data-bs-theme="dark">
			<header className="top">
				<div className="title-row">
					<h1>Leiloa-mos</h1>
					{data && <span className="count">{results.length} leilões</span>}
				</div>
				<input
					type="search"
					className="form-control form-control-sm"
					placeholder="Procurar (ex: moradia, BMW, Esposende)"
					value={filters.q}
					onChange={(e) => update({ q: e.target.value })}
					aria-label="Procurar"
				/>
				<div className="chips">
					<button className={filters.sel ? 'on' : ''} onClick={() => update({ sel: !filters.sel, t: '' })}>
						⭐ Para vocês <small>{(picks || []).length}</small>
					</button>
					<button className={!filters.t && !filters.sel ? 'on' : ''} onClick={() => update({ t: '', sel: false })}>
						Tudo
					</button>
					{Object.keys({ ...TYPES, ...typeCounts }).map((t) => (
						<button key={t} className={filters.t === t ? 'on' : ''} onClick={() => update({ t: filters.t === t ? '' : t })}>
							{typeLabel(t)} <small>{typeCounts[t] || 0}</small>
						</button>
					))}
				</div>
				<div className="selects" style={filters.sel ? { display: 'none' } : undefined}>
					<select
						className="form-select form-select-sm"
						value={filters.km}
						onChange={(e) => update({ km: +e.target.value })}
						aria-label="Distância">
						{DISTANCES.map((d) => (
							<option key={d} value={d}>
								{d ? `Até ${d} km` : 'Qualquer distância'}
							</option>
						))}
					</select>
					<select
						className="form-select form-select-sm"
						value={filters.s}
						onChange={(e) => update({ s: e.target.value })}
						aria-label="Ordenar">
						{Object.entries(SORTS).map(([k, [label]]) => (
							<option key={k} value={k}>
								{label}
							</option>
						))}
					</select>
				</div>
			</header>

			<main>
				{error && (
					<div className="state">
						<p>Não foi possível carregar os leilões.</p>
						<button className="btn btn-primary" onClick={load}>
							Tentar de novo
						</button>
					</div>
				)}
				{!data && !error && <div className="state">A carregar leilões…</div>}
				{data && !results.length && (
					<div className="state">
						<p>Nenhum leilão com estes filtros.</p>
						<button className="btn btn-outline-light btn-sm" onClick={() => update({ t: '', km: 0, q: '' })}>
							Limpar filtros
						</button>
					</div>
				)}
				{results.slice(0, shown).map((a) => (
					<AuctionCard
						key={a.id}
						a={a}
						pick={(picks || []).find((p) => p.id === a.id)}
						onOpenPhoto={(images, index) => setViewer({ images, index })}
					/>
				))}
				<div ref={sentinel} />
			</main>

			{viewer && <PhotoViewer images={viewer.images} index={viewer.index} onClose={closeViewer} />}
		</div>
	);
}
