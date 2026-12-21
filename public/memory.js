"use strict";
/* ================================================================
   JARVIS memory rules. No DOM, no network, no randomness.
   This file decides which words a memory is about and which
   memories get linked. The demo and the real thing both use it.

     memory  {id, text, role:'user'|'jarvis', topics[], ts}
     link    {a, b, strength}
             strength >= 1   number of topic words the two share
             strength 0.5    no shared word, one was said right after the other
   ================================================================ */
const Memory = (() => {
  const STOP = new Set(("the a an and or but if then else of to in on at for with without from by as is are was were be been being this that these those it its i you he she we they them us my your our their me him her do does did done have has had will would can could should may might must not no yes so just now here there what when where why how which who whom whose about into over under again more most some any all each every few many much such only own same than too very s t can't don't im i'm ok okay hey hi hello please thanks thank get got make made go going want need know think like really".split(" ")));

  // turn raw text into a few topic words
  function extractTopics(text, max = 5) {
    const words = (text || "").toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").split(/\s+/).filter(Boolean);
    const freq = new Map();
    for (const w of words) {
      const t = w.replace(/^'+|'+$/g, "");
      if (t.length < 3 || STOP.has(t) || /^\d+$/.test(t)) continue;
      freq.set(t, (freq.get(t) || 0) + 1);
    }
    // capitalised words in the original often name things, so they weigh more
    for (const m of (text || "").matchAll(/\b([A-Z][a-zA-Z]{2,})\b/g)) {
      const t = m[1].toLowerCase(); if (STOP.has(t)) continue;
      freq.set(t, (freq.get(t) || 0) + 2);
    }
    return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(e => e[0]);
  }

  // topic words two memories have in common, in the order the second one lists them
  function sharedWords(A, B) {
    if (!A || !B) return [];
    const set = new Set(A);
    return B.filter(t => set.has(t));
  }

  function addLink(links, a, b, strength) {
    if (a === b) return null;
    const l = links.find(x => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    if (l) { l.strength = Math.max(l.strength, strength); return l; }
    const made = { a, b, strength };
    links.push(made);
    return made;
  }

  // Link memory i to the four earlier memories that share the most words with it,
  // and to the one said just before it.
  function linkOne(mems, i, links) {
    const m = mems[i], made = [];
    mems.slice(0, i).map(o => ({ o, s: sharedWords(m.topics, o.topics).length })).filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s).slice(0, 4)
      .forEach(({ o, s }) => made.push(addLink(links, m.id, o.id, s)));
    if (i > 0) made.push(addLink(links, m.id, mems[i - 1].id, 0.5));
    return made.filter(Boolean);
  }

  // rebuild every link (first load of the samples, or memories saved before links were)
  function linkAll(mems) {
    const links = [];
    for (let i = 0; i < mems.length; i++) linkOne(mems, i, links);
    return links;
  }

  function stats(mems, links) {
    const topics = new Map();
    mems.forEach(n => (n.topics || []).forEach(t => topics.set(t, (topics.get(t) || 0) + 1)));
    const top = [...topics.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    return { nodes: mems.length, links: links.length, topics: top.map(e => e[0]), counts: top };
  }

  return { STOP, extractTopics, sharedWords, linkOne, linkAll, stats };
})();
