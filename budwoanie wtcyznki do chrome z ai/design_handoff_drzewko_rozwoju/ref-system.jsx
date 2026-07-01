/* system.jsx — Solo Leveling "Okno statusu": radar staty u góry + lista przedmiotów */
const { useState, useEffect, useMemo } = React;

const SUBJECTS = [
  { name: "Matematyka",      lvl: 7, pct: 62, hours: 41, rank: "A", trend: "up",   days: 0,  rust: false, next: 23 },
  { name: "Algorytmy",       lvl: 6, pct: 70, hours: 31, rank: "A", trend: "up",   days: 0,  rust: false, next: 18 },
  { name: "Programowanie",   lvl: 6, pct: 30, hours: 33, rank: "A", trend: "up",   days: 1,  rust: false, next: 44 },
  { name: "Fizyka",          lvl: 5, pct: 80, hours: 26, rank: "B", trend: "flat", days: 2,  rust: false, next: 12 },
  { name: "Sztuczna intel.", lvl: 5, pct: 90, hours: 23, rank: "B", trend: "up",   days: 0,  rust: false, next: 6  },
  { name: "Chemia",          lvl: 5, pct: 22, hours: 24, rank: "B", trend: "up",   days: 1,  rust: false, next: 49 },
  { name: "Angielski",       lvl: 4, pct: 45, hours: 19, rank: "B", trend: "down", days: 6,  rust: true,  next: 34 },
  { name: "Bazy danych",     lvl: 4, pct: 38, hours: 17, rank: "C", trend: "flat", days: 4,  rust: false, next: 38 },
  { name: "Sieci",           lvl: 4, pct: 60, hours: 16, rank: "C", trend: "up",   days: 2,  rust: false, next: 25 },
  { name: "Elektronika",     lvl: 3, pct: 12, hours: 11, rank: "C", trend: "up",   days: 3,  rust: false, next: 53 },
  { name: "Mechanika",       lvl: 3, pct: 33, hours: 12, rank: "C", trend: "flat", days: 5,  rust: false, next: 41 },
  { name: "Niemiecki",       lvl: 3, pct: 18, hours: 9,  rank: "D", trend: "down", days: 11, rust: true,  next: 48 },
  { name: "Statystyka",      lvl: 2, pct: 55, hours: 6,  rank: "D", trend: "down", days: 9,  rust: true,  next: 27 },
  { name: "Ekonomia",        lvl: 2, pct: 48, hours: 7,  rank: "D", trend: "down", days: 8,  rust: true,  next: 31 },
  { name: "Filozofia",       lvl: 1, pct: 40, hours: 3,  rank: "E", trend: "down", days: 14, rust: true,  next: 36 },
];

const ACCENTS = {
  "#3fc6ff": { a2: "#7ad6ff", deep: "#0a2a44" }, // cyan
  "#7c5cff": { a2: "#b6a3ff", deep: "#221049" }, // violet
  "#34e29b": { a2: "#8ff5c8", deep: "#06382a" }, // emerald
  "#ffb13f": { a2: "#ffd58a", deep: "#3d2807" }, // amber
};

function rankColor(r){
  return { S:"var(--rank-S)", A:"var(--rank-A)", B:"var(--rank-B)", C:"var(--rank-C)", D:"var(--rank-D)", E:"var(--rank-E)" }[r] || "var(--accent)";
}

function Brackets(){
  return <><i className="bracket tl"></i><i className="bracket tr"></i><i className="bracket bl"></i><i className="bracket br"></i></>;
}

/* ---------- Holographic radar ---------- */
function Radar({ subjects, size = 420 }){
  const cx = size/2, cy = size/2 + 6, R = size/2 - 78;
  const n = subjects.length, maxLvl = 8;
  const ang = (i) => (-Math.PI/2) + i*2*Math.PI/n;
  const pt = (i,r) => [cx + Math.cos(ang(i))*R*r, cy + Math.sin(ang(i))*R*r];
  const rings = [0.25,0.5,0.75,1];
  const poly = (r) => subjects.map((_,i)=>pt(i,r).join(",")).join(" ");
  const data = subjects.map((s,i)=>pt(i, Math.max(0.08, s.lvl/maxLvl)).join(",")).join(" ");
  return (
    <svg width="100%" viewBox={`-118 -6 ${size+236} ${size+18}`} style={{ overflow:"visible", display:"block" }}>
      <defs>
        <radialGradient id="rfill" cx="50%" cy="50%" r="60%">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.42"/>
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.10"/>
        </radialGradient>
      </defs>
      {rings.map((r)=>(<polygon key={r} points={poly(r)} fill="none" stroke="var(--line)" strokeWidth="1" />))}
      {subjects.map((_,i)=>{const[x,y]=pt(i,1);return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="var(--line)" strokeWidth="1"/>;})}
      <polygon points={data} fill="url(#rfill)" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round"
        style={{ filter:"drop-shadow(0 0 8px var(--accent))" }} />
      {subjects.map((s,i)=>{const[x,y]=pt(i,Math.max(0.08,s.lvl/maxLvl));
        return <circle key={i} cx={x} cy={y} r="4" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2.5" style={{filter:"drop-shadow(0 0 5px var(--accent))"}}/>;})}
      {subjects.map((s,i)=>{const[x,y]=pt(i,1.2);
        const anchor = Math.abs(x-cx) < 6 ? "middle" : (x > cx ? "start" : "end");
        return (
          <text key={i} x={x} y={y} textAnchor={anchor} dominantBaseline="middle">
            <tspan style={{fontFamily:"var(--font-head)",fontWeight:600,fontSize:13,fill:"var(--ink)",letterSpacing:".5px",textTransform:"uppercase"}}>{s.name}</tspan>
            <tspan dx="6" style={{fontFamily:"var(--font-display)",fontWeight:800,fontSize:13,fill:"var(--accent)"}}>{s.lvl}</tspan>
          </text>
        );})}
    </svg>
  );
}

/* ---------- List row ---------- */
function Row({ s, idx }){
  const rc = rankColor(s.rank);
  const trendIcon = s.trend === "up" ? "▲" : s.trend === "down" ? "▼" : "—";
  return (
    <div className={"card panel lit clip" + (s.rust ? " rust" : "")} style={{ animationDelay:(idx*0.035)+"s" }}>
      <Brackets/>
      <div className="top">
        <span>◤ {s.rank}-RANK</span>
        <span className="st">{s.rust ? "ZANIEDBANY" : "AKTYWNY"}</span>
      </div>
      <div className="body">
        <div className="rankbadge" style={{ "--rc": rc }}>
          <span className="rk">{s.rank}</span>
          <span className="rl">RANK</span>
        </div>
        <div className="meta">
          <div className="nm">{s.name}</div>
          <div className="lv">LVL {s.lvl} · {s.hours} H</div>
          <div className="xp"><i style={{ width: s.pct + "%" }}></i></div>
          <div className="foot">
            <span className={"trend-"+s.trend}>{trendIcon} {s.rust ? `−1 LVL za ${14 - s.days} dni` : (s.trend==="up" ? "ROŚNIE" : s.trend==="down" ? "SPADA" : "STABILNIE")}</span>
            <span className="next">{s.rust ? "ODŚWIEŻ →" : `DO LVL ${s.lvl+1}: ${s.next} MIN`}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "accent": "#3fc6ff",
  "scan": true,
  "glow": 1,
  "sort": "lvl"
}/*EDITMODE-END*/;

function App(){
  const [t, setTweak] = useTweaks(TWEAK_DEFAULTS);
  const [sort, setSort] = useState("lvl");

  useEffect(()=>{
    const r = document.documentElement, m = ACCENTS[t.accent] || ACCENTS["#3fc6ff"];
    r.style.setProperty("--accent", t.accent);
    r.style.setProperty("--accent-2", m.a2);
    r.style.setProperty("--accent-deep", m.deep);
    r.style.setProperty("--glow", t.glow);
    document.body.classList.toggle("no-scan", !t.scan);
  }, [t.accent, t.glow, t.scan]);

  const sorted = useMemo(()=>{
    const a = [...SUBJECTS];
    if (sort === "lvl")    a.sort((x,y)=> y.lvl - x.lvl || y.pct - x.pct);
    if (sort === "hours")  a.sort((x,y)=> y.hours - x.hours);
    if (sort === "rust")   a.sort((x,y)=> (y.rust?1:0)-(x.rust?1:0) || y.days - x.days);
    return a;
  }, [sort]);

  const radarSubs = useMemo(()=> [...SUBJECTS].sort((a,b)=> b.lvl - a.lvl || b.hours - a.hours).slice(0,6), []);
  const totalH = SUBJECTS.reduce((s,x)=>s+x.hours,0);
  const playerLvl = Math.round(SUBJECTS.reduce((s,x)=>s+x.lvl,0) / 2);

  return (
    <div className="wrap">
      {/* header */}
      <div className="sys-tag">SYSTEM <span className="blink">●</span> ONLINE</div>
      <div className="hero">
        <div className="ident panel lit clip">
          <Brackets/>
          <div className="role">Gracz · <b>Klasa: Student</b></div>
          <h1>Okno statusu</h1>
          <div className="role" style={{ fontSize:15, marginTop:4 }}>Twoje przedmioty rosną z czasem skupionej nauki</div>
        </div>
        <div className="lvlbox panel lit clip">
          <Brackets/>
          <div className="k">POZIOM</div>
          <div className="big">{playerLvl}</div>
          <div className="hr">RANGA · A</div>
        </div>
      </div>

      {/* radar + stats */}
      <div className="seclead">
        <h2>Karta postaci</h2><span className="ln"></span><span className="cnt">TOP 6 OSI</span>
      </div>
      <div style={{ display:"flex", gap:14, flexWrap:"wrap", marginBottom:30 }}>
        <div className="panel lit clip" style={{ flex:"1 1 380px", minWidth:300, padding:"10px 18px 18px", position:"relative" }}>
          <Brackets/>
          <Radar subjects={radarSubs} />
        </div>
        <div style={{ flex:"1 1 300px", minWidth:260, display:"flex", flexDirection:"column", gap:14 }}>
          <div className="stat panel lit clip"><Brackets/>
            <div className="k">Łącznie godzin</div>
            <div className="v">{totalH}<small> H</small></div>
            <div className="sub">15 przedmiotów w treningu</div>
          </div>
          <div className="stat panel lit clip"><Brackets/>
            <div className="k">Streak</div>
            <div className="v">12<small> DNI</small></div>
            <div className="sub">Nie przerwij łańcucha</div>
          </div>
          <div className="stat panel lit clip"><Brackets/>
            <div className="k">Najlepszy przedmiot</div>
            <div className="v" style={{ fontSize:26, fontFamily:"var(--font-head)" }}>Matematyka</div>
            <div className="sub">LVL 7 · ranga A · 41 h</div>
          </div>
        </div>
      </div>

      {/* dzienne zadania (questy) */}
      <QuestBoard/>

      {/* subject list */}
      <div className="seclead">
        <h2>Przedmioty</h2><span className="ln"></span><span className="cnt">{SUBJECTS.length} AKTYWNYCH</span>
      </div>
      <div className="toolbar">
        <div className="seg">
          <button className={sort==="lvl"?"on":""} onClick={()=>setSort("lvl")}>Poziom</button>
          <button className={sort==="hours"?"on":""} onClick={()=>setSort("hours")}>Godziny</button>
          <button className={sort==="rust"?"on":""} onClick={()=>setSort("rust")}>Zaniedbane</button>
        </div>
        <button className="addbtn">+ Dodaj przedmiot</button>
      </div>
      <div className="grid">
        {sorted.map((s,i)=> <Row key={s.name} s={s} idx={i} />)}
      </div>

      <div className="footnote">75 MIN SKUPIENIA = LVL 1 · KAŻDY KOLEJNY POZIOM DŁUŻSZY · ZANIEDBANIE = DECAY (LEVEL TO PODŁOGA)</div>

      {/* notification */}
      <div className="notif-wrap">
        <div className="notif panel lit clip"><Brackets/>
          <div className="nh"><span>◈ POWIADOMIENIE SYSTEMU</span><span className="x">✕</span></div>
          <div className="nb">
            <div className="up">LEVEL UP!</div>
            <div className="det">Matematyka osiągnęła <b>LVL 7</b> · +45 min skupienia · ranga <b>A</b> utrzymana</div>
          </div>
        </div>
      </div>

      <TweaksPanel>
        <TweakSection label="System" />
        <TweakColor label="Kolor energii" value={t.accent}
          options={Object.keys(ACCENTS)} onChange={(v)=>setTweak("accent", v)} />
        <TweakSlider label="Intensywność poświaty" min={0} max={1.6} step={0.1} value={t.glow}
          onChange={(v)=>setTweak("glow", v)} />
        <TweakToggle label="Skan-linie (efekt ekranu)" value={t.scan}
          onChange={(v)=>setTweak("scan", v)} />
      </TweaksPanel>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App/>);
