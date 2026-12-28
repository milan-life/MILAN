#!/usr/bin/env python3
"""Fortloom v4 teacher data: DeepSeek V3.2 on Amazon Bedrock writes the questions and the answers.
Runs on the MILAN EC2 with its IAM role. Languages, topics, filters and the output format come from gen_data.py,
so the data matches earlier rounds. A hard dollar budget stops every call once it is reached."""
import argparse, json, os, random, sys, threading
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_data as G
import boto3
from botocore.config import Config

MILAN_FACTS = ("Facts about MILAN. Use only these when asked about MILAN; if something is not listed here, say you are not sure. "
               "MILAN (milanlife.in) is a privacy-first social network built in India, available as an Android app. "
               "People share photos, videos, stories and Reels, and chat with each other. MILAN shows no ads and does not sell data. "
               "Each person's content lives in their own private data space. Creators can set their own value for their content. "
               "MILAN includes Chameleon, a private browser for Android, and MILAN for TV: open milanlife.in/tv in any TV browser and "
               "approve the code shown there in the phone app under Settings, MILAN for TV. Fortloom is the AI assistant inside MILAN, built by the MILAN team.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True); ap.add_argument("--eval", required=True)
    ap.add_argument("--region", default="ap-southeast-2"); ap.add_argument("--model", default="deepseek.v3.2")
    ap.add_argument("--per", type=int, default=8); ap.add_argument("--max-q", type=int, default=6000)
    ap.add_argument("--limit-prompts", type=int, default=0); ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--budget", type=float, required=True, help="hard stop in USD")
    ap.add_argument("--in-rate", type=float, default=0.74); ap.add_argument("--out-rate", type=float, default=2.22)
    a = ap.parse_args()
    banned = {G.key(json.loads(l)["q"]) for l in open(a.eval, encoding="utf-8") if l.strip()}
    cli = boto3.client("bedrock-runtime", region_name=a.region, config=Config(retries={"max_attempts": 10, "mode": "adaptive"}, read_timeout=180))
    lock, stop, U = threading.Lock(), threading.Event(), {"in": 0, "out": 0, "calls": 0, "err": 0}
    cost = lambda: U["in"] / 1e6 * a.in_rate + U["out"] / 1e6 * a.out_rate

    def ask(system, user, temp, maxtok, need_end):
        if stop.is_set(): return None
        try:
            r = cli.converse(modelId=a.model, system=[{"text": system}], messages=[{"role": "user", "content": [{"text": user}]}],
                             inferenceConfig={"temperature": temp, "maxTokens": maxtok})
        except Exception as e:
            with lock: U["err"] += 1
            if U["err"] <= 3: print("bedrock error: %s" % str(e)[:160], flush=True)
            return None
        u = r.get("usage", {})
        with lock:
            U["in"] += u.get("inputTokens", 0); U["out"] += u.get("outputTokens", 0); U["calls"] += 1
            if cost() >= a.budget and not stop.is_set(): stop.set(); print("BUDGET REACHED: $%.2f - stopping" % cost(), flush=True)
        if need_end and r.get("stopReason") != "end_turn": return None
        return "".join(c.get("text", "") for c in r["output"]["message"]["content"] if "text" in c).strip()

    jobs = []
    for code, (name, script, w) in G.LANGS.items():
        for ti, topic in enumerate(G.TOPICS):
            for k in range(w): jobs.append((code, name, topic, G.AUDIENCE[(ti + k * 3) % len(G.AUDIENCE)]))
    total_prompts = len(jobs)
    if a.limit_prompts: random.Random(7).shuffle(jobs); jobs = jobs[: a.limit_prompts]
    qsys = "You write realistic questions that people type to an AI assistant. Output only a JSON list of strings."
    def stage1(j):
        code, name, topic, who = j
        t = ask(qsys, "Write %d different questions that %s might ask an AI assistant about: %s. Write every question in %s. "
                      "Make each question specific and natural, the way real people type, and do not number them. Return a JSON list of %d strings."
                      % (a.per, who, topic, name, a.per), 0.9, 1500, False)
        return j, t
    with ThreadPoolExecutor(a.workers) as ex: r1 = list(ex.map(stage1, jobs))
    c1 = cost(); qs, seen = {}, set()
    for (code, name, topic, who), t in r1:
        for q in G.parse_list(t or "")[: a.per]:
            k = G.key(q)
            if 8 <= len(q) <= 400 and k not in seen and k not in banned and G.lang_ok(q, code):
                seen.add(k); qs.setdefault(code, []).append((code, topic, q))
    pool = []
    while any(qs.values()) and len(pool) < a.max_q:
        for code in list(qs):
            if qs[code] and len(pool) < a.max_q: pool.append(qs[code].pop(0))
    print("stage 1: %d questions from %d prompts | $%.3f" % (len(pool), len(jobs), c1), flush=True)
    teach = ("You are Fortloom, the AI assistant inside MILAN (milanlife.in). " + MILAN_FACTS + " Give a correct, helpful answer. "
             "Be brief: at most 6 short sentences, or up to 6 numbered steps, or a short code block with one line of explanation. "
             "Reply only in %s. Do not mention today's date or the time. Never invent facts; if the question needs live data such as news, "
             "prices or weather, say briefly that live sources must be checked.")
    def stage2(item):
        code, topic, q = item
        return item, ask(teach % G.LANGS[code][0], q, 0.3, 500, True)
    with ThreadPoolExecutor(a.workers) as ex: r2 = list(ex.map(stage2, pool))
    c2 = cost() - c1; kept, stats = 0, {}
    with open(a.out, "w", encoding="utf-8") as f:
        for (code, topic, q), ans in r2:
            if not ans or not 10 <= len(ans) <= 2500 or "<think>" in ans or not G.lang_ok(ans, code): continue
            sysmsg = "You are Fortloom, the AI assistant built into MILAN (milanlife.in). Answer correctly and briefly.\nReply language: %s." % G.LANGS[code][0].split(" (")[0]
            f.write(json.dumps({"lang": code, "topic": topic, "teacher": a.model, "messages": [{"role": "system", "content": sysmsg},
                                {"role": "user", "content": q}, {"role": "assistant", "content": ans}]}, ensure_ascii=False) + "\n")
            kept += 1; stats[code] = stats.get(code, 0) + 1
    print("stage 2: kept %d of %d answers | per language: %s" % (kept, len(pool), " ".join("%s=%d" % kv for kv in sorted(stats.items()))), flush=True)
    print("tokens in %d, out %d | calls %d, errors %d | cost $%.3f (rates $%.2f/$%.2f per 1M, assumed)" % (U["in"], U["out"], U["calls"], U["err"], cost(), a.in_rate, a.out_rate), flush=True)
    if a.limit_prompts and jobs and pool:
        yq = len(pool) / len(jobs); full_q = min(a.max_q, int(yq * total_prompts))
        proj = c1 / len(jobs) * total_prompts + (c2 / max(1, len(pool))) * full_q
        print("PROJECTION for a full run: %d prompts -> ~%d questions -> about $%.2f" % (total_prompts, full_q, proj), flush=True)


if __name__ == "__main__":
    main()
