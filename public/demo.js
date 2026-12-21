"use strict";
/* ================================================================
   Demo mode: sample memories and a word search.
   There is no AI model here and nothing is saved. The samples are
   made up. A reply quotes the memory that shares the rarest words
   with what was typed, and says which words matched.
   ================================================================ */
const Demo = (() => {
  // [who, text]. Order matters: neighbours are linked as "said next".
  const SAMPLES = [
    ["user", "Canoe trip starts Friday. The tent is still in the garage."],
    ["jarvis", "Canoe trip list: tent, stove, rain jackets, rope."],
    ["user", "Borrow the camp stove from the neighbour before Friday."],
    ["user", "Tomatoes need water every second morning."],
    ["user", "Basil likes shade in the afternoon."],
    ["jarvis", "Tomatoes and basil share one garden bed, so water both together."],
    ["user", "The bike chain slips on steep hills."],
    ["jarvis", "Oil the bike chain after rain, then test it on the hills."],
    ["user", "Sourdough starter gets fed at nine each night."],
    ["user", "Bread burned at the bottom. Lower the oven rack."],
    ["jarvis", "Sourdough bread: feed the starter at night, bake in the morning."],
    ["user", "The lighthouse book is due back at the library Tuesday."],
    ["user", "Bring the lighthouse book on the canoe trip."],
    ["jarvis", "The library is on the bike route home, past the garden centre."],
    ["user", "Guitar strings go flat when the weather turns cold."],
    ["user", "Learn the guitar chorus slowly, then add the strings."],
    ["jarvis", "Rain in the weather forecast for Friday. Pack jackets."],
    ["user", "Lunch idea: tomatoes, basil and cheese on sourdough bread."],
    ["user", "The rope in the garage is long enough to tie down the canoe."],
    ["jarvis", "Garden centre closes early Sunday. Buy stakes for the tomatoes before noon."],
    ["user", "A cold morning is best for steep hills on the bike."],
    ["user", "Stars were clear at the lake. Bring the star chart next trip."],
    ["jarvis", "The lake is an hour past the lighthouse road."],
    ["user", "The oven light is broken, so check the bread with a torch."],
    ["user", "Play the guitar by the lake if there is no rain."],
    ["jarvis", "Star chart, torch and rope are in the garage."],
  ];

  function samples() {
    const n = SAMPLES.length, t = Date.now();
    return SAMPLES.map(([role, text], i) => ({
      id: "sample-" + i, role, text, sample: true,
      topics: Memory.extractTopics(text), ts: t - (n - i) * 36e5
    }));
  }

  const EXTRA = new Set("tell remember remind say said told anything everything something find show list much often day time last next did much idea ideas back".split(" "));
  const stem = w => { const s = w.replace(/(?:'s|ing|ed|es|s)$/, ""); return s.length >= 3 ? s : w; };
  const terms = text => [...new Map((text.toLowerCase().match(/[a-z][a-z'-]+/g) || [])
    .filter(w => w.length > 2 && !Memory.STOP.has(w) && !EXTRA.has(w)).map(w => [stem(w), w])).entries()];

  const isQuestion = t => /\?\s*$/.test(t) ||
    /^(what|when|where|who|why|how|which|do|does|did|is|are|can|could|should|will|tell|show|list|find|remind|any)\b/i.test(t);
  const quote = m => `“${m.text}”`;

  // Look up a question in the sample memories plus whatever the visitor has told it.
  function search(text, mems) {
    const pool = mems.filter(m => !m.asked && !m.reply).map(m => ({ m, stems: new Set(terms(m.text).map(t => t[0])) }));
    const want = terms(text).map(([s, w]) => ({ s, w, df: pool.filter(p => p.stems.has(s)).length })).filter(q => q.df);
    const hits = pool.map(p => {
      const got = want.filter(q => p.stems.has(q.s));
      return { m: p.m, size: p.stems.size, words: got.map(q => q.w), score: got.reduce((a, q) => a + Math.log(1 + pool.length / q.df), 0) };
    }).filter(h => h.score > 0).sort((a, b) => b.score - a.score || a.size - b.size);
    const best = hits.length ? hits[0].score : 0;
    const kept = hits.filter(h => h.score >= best * 0.95).slice(0, 2);
    return { mems: kept.map(h => h.m), words: [...new Set(kept.flatMap(h => h.words))] };
  }

  /* near: [{mem, words[]}] = what the real linking rules just joined the new memory to.
     Returns { text, used:[memory], note, topics } */
  function answer(text, mems, near) {
    if (/^\s*(hi|hello|hey|good (morning|evening|afternoon))\b[^a-z]*(jarvis)?\W*$/i.test(text))
      return { text: "Hello. This is the demo, so I can only look things up in the memories you see here. Ask about the garden, the canoe trip or the bike.", used: [], note: "A fixed greeting.", topics: [] };

    if (/on my mind|summar|status report|what do you (know|remember)/i.test(text)) {
      const top = Memory.stats(mems.filter(m => !m.asked && !m.reply), []).counts.slice(0, 4);
      return { text: "The words that come up most are " + top.map(([w, n]) => `${w} (${n})`).join(", ") + ".",
        used: mems.filter(m => !m.asked && !m.reply && m.topics.includes(top[0][0])),
        note: "A word count over the memories in this demo.", topics: top.map(t => t[0]) };
    }

    if (isQuestion(text)) {
      const r = search(text, mems);
      if (!r.mems.length) return {
        text: "Nothing in this demo mentions that. Tell me something about it, then ask again.",
        used: [], note: "No memory shares a word with your question.", topics: [] };
      const lines = r.mems.map((m, i) => (m.role === "user" ? (i ? "You also said: " : "You said: ") : (i ? "I also noted: " : "I noted: ")) + quote(m));
      return { text: lines.join(" "), used: r.mems, note: "Matched on " + r.words.join(", ") + ".",
        topics: Memory.extractTopics(r.mems.map(m => m.text).join(" ")) };
    }

    const kin = near.filter(k => k.words.length);
    if (kin.length) return {
      text: `Noted. That connects to ${quote(kin[0].mem)}` + (kin.length > 1 ? ` and ${kin.length - 1} other ${kin.length > 2 ? "memories" : "memory"}.` : ""),
      used: kin.map(k => k.mem), note: "Shared words: " + [...new Set(kin.flatMap(k => k.words))].join(", ") + ".",
      topics: Memory.extractTopics(kin[0].mem.text) };
    return { text: "Noted. No other memory shares a word with that yet, so it is only joined to the last thing said.",
      used: [], note: "No shared words found.", topics: [] };
  }

  return { samples, answer, isQuestion };
})();
