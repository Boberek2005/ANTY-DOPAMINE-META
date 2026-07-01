/* quests.jsx — "Dzienne zadania" (Daily Quest) — Solo Leveling System window.
   Wpisujesz questy na dziś, odhaczasz w trakcie nauki, za każdy leci dodatkowa kasa.
   Stan trzymany w localStorage, żeby przetrwał odświeżenie. */
const { useState, useEffect, useRef } = React;

const QUEST_KEY = "soloQuests_v1";
const DEFAULT_REWARD = 15; // zł za quest

const SEED = [
  { id: 1, text: "Analiza — 20 zadań z całek", subject: "Matematyka", reward: 20, done: false },
  { id: 2, text: "Powtórka fiszek (45 szt.)",   subject: "Angielski",   reward: 10, done: true  },
  { id: 3, text: "Projekt: dokończyć moduł logowania", subject: "Programowanie", reward: 25, done: false },
  { id: 4, text: "Przeczytać rozdział 4 + notatki", subject: "Fizyka", reward: 15, done: false },
];

function load(){
  try{ const r = JSON.parse(localStorage.getItem(QUEST_KEY)); if(Array.isArray(r)) return r; }catch(e){}
  return SEED;
}

function QuestBoard(){
  const [quests, setQuests] = useState(load);
  const [text, setText] = useState("");
  const [reward, setReward] = useState(DEFAULT_REWARD);
  const [justId, setJustId] = useState(null);
  const inputRef = useRef(null);

  useEffect(()=>{ try{ localStorage.setItem(QUEST_KEY, JSON.stringify(quests)); }catch(e){} }, [quests]);

  const total = quests.length;
  const doneList = quests.filter(q=>q.done);
  const doneCount = doneList.length;
  const cash = doneList.reduce((s,q)=>s+q.reward, 0);
  const pct = total ? Math.round(doneCount/total*100) : 0;
  const active = quests.find(q=>!q.done) || null;
  const fmt = (n)=> n.toLocaleString('pl-PL') + " zł";

  function toggle(id){
    setQuests(qs => qs.map(q => q.id===id ? {...q, done:!q.done} : q));
    const q = quests.find(x=>x.id===id);
    if (q && !q.done){ setJustId(id); setTimeout(()=>setJustId(null), 360); }
  }
  function add(){
    const t = text.trim(); if(!t) return;
    const r = Math.max(0, parseInt(reward,10) || DEFAULT_REWARD);
    setQuests(qs => [...qs, { id: Date.now(), text:t, subject:"", reward:r, done:false }]);
    setText(""); setReward(DEFAULT_REWARD);
    if(inputRef.current) inputRef.current.focus();
  }
  function del(id){ setQuests(qs => qs.filter(q=>q.id!==id)); }

  return (
    <>
      <div className="seclead">
        <h2>Dzienne zadania</h2><span className="ln"></span>
        <span className="cnt">{doneCount}/{total} ZALICZONE</span>
      </div>

      <div className="panel lit clip" style={{ padding:0, overflow:"hidden", marginBottom:30 }}>
        <i className="bracket tl"></i><i className="bracket tr"></i><i className="bracket bl"></i><i className="bracket br"></i>
        <div className="quest-top">
          <span>◈ OKNO ZADAŃ</span>
          <span className="warn">⚠ NAGRODA ZA UKOŃCZENIE</span>
        </div>

        <div className="quest-body">
          {/* pasek aktywnego questa */}
          <div className={"active-bar" + (active ? "" : " empty")}>
            <span className="ab-k">{active ? "TERAZ" : "—"}</span>
            <span className="ab-name">{active ? active.text : "Wszystkie zadania ukończone"}</span>
            {active && <span className="ab-rw">+{fmt(active.reward)}</span>}
          </div>

          {/* pasek postępu + kasa */}
          <div className="quest-prog">
            <span className="pcount">{doneCount}/{total}</span>
            <div className="pbar"><i style={{ width: pct + "%" }}></i></div>
            <span className="pcash">{fmt(cash)}</span>
          </div>

          {/* lista */}
          {total === 0 ? (
            <div className="quest-allclear">Dodaj pierwsze zadanie na dziś ↓</div>
          ) : (
            <div className="quest-list">
              {quests.map(q => (
                <div key={q.id}
                  className={"quest-item" + (q.done?" done":"") + (q.id===justId?" justdone":"")}
                  onClick={()=>toggle(q.id)}>
                  <div className="qbox">{q.done ? "✓" : ""}</div>
                  <div className="qtext">
                    <div className="qname">{q.text}</div>
                    {q.subject && <div className="qsub">{q.subject}</div>}
                  </div>
                  <div className="qrw">+{fmt(q.reward)}</div>
                  <div className="qdel" onClick={(e)=>{e.stopPropagation();del(q.id);}} title="Usuń">✕</div>
                </div>
              ))}
            </div>
          )}

          {/* dodawanie */}
          <div className="quest-add">
            <input ref={inputRef} value={text} placeholder="Nowy quest na dziś (np. „Rozdział 5 + 10 zadań”)"
              onChange={e=>setText(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter") add(); }} />
            <input className="reward-in" value={reward} type="number" min="0"
              onChange={e=>setReward(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter") add(); }} title="Nagroda w zł" />
            <button onClick={add}>+ Dodaj</button>
          </div>
        </div>
      </div>
    </>
  );
}

window.QuestBoard = QuestBoard;
