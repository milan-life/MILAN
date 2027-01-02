#!/usr/bin/env python3
"""Fortloom big teacher data: DeepSeek V3.2 on Amazon Bedrock writes the questions and the answers.
Runs on the MILAN EC2 with its IAM role. Languages, topics and filters come from gen_data.py, like earlier rounds.
Every result is written to disk at once, so a stopped run resumes where it left off.
A hard dollar budget, kept across restarts, stops every call once it is reached."""
import argparse, json, os, random, sys, threading, time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_data as G
import boto3
from botocore.config import Config

MILAN_FACTS = ("Facts about MILAN. Use only these when asked about MILAN; if something is not listed here, say you are not sure. "
               "MILAN (milanlife.in) is a privacy-first social network built in India, available as an Android app. "
               "People share photos, videos, stories and Reels, and chat with each other. MILAN shows no ads and does not sell data. "
               "Each person's content lives in their own private data space, a Decentralized Web Node (part of Web5). "
               "Creators can set their own value for their content. MILAN includes Chameleon, a private browser for Android, and MILAN for TV: "
               "open milanlife.in/tv in any TV browser and approve the code shown there in the phone app under Settings, MILAN for TV. "
               "MILAN Lens in the app menu identifies objects seen through the camera. In Settings, Privacy, people can choose to share their "
               "public text posts to the Fediverse (Mastodon and similar apps), where others can follow them at @username@milanlife.in; it is off by default. "
               "Fortloom is the AI assistant inside MILAN, built by the MILAN team.")

STYLES = [
    "simple beginner questions", "advanced, detailed questions", "'why' questions that ask for the reason behind something",
    "'how do I' questions that need clear steps", "questions comparing two things",
    "questions that need step-by-step reasoning or a small calculation", "questions about a common mistake or misunderstanding",
    "questions set in a real-life situation in India", "questions set in a real-life situation outside India",
    "short one-line questions typed quickly on a phone", "questions from someone confused who needs a patient explanation",
    "questions asking for an example", "questions asking for a definition in simple words",
    "questions asking for advice on what to do next", "tricky questions that test careful thinking",
    "questions asking whether a common claim is true",
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True); ap.add_argument("--eval", required=True)
    ap.add_argument("--region", default="ap-southeast-2"); ap.add_argument("--model", default="deepseek.v3.2")
    ap.add_argument("--target", type=int, default=200000, help="answers to keep")
    ap.add_argument("--per", type=int, default=12); ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--limit-prompts", type=int, default=0, help="pilot: only this many question prompts")
    ap.add_argument("--budget", type=float, required=True, help="hard stop in USD, kept across restarts")
    ap.add_argument("--in-rate", type=float, default=0.74); ap.add_argument("--out-rate", type=float, default=2.22)
    a = ap.parse_args()
    qpath, cpath, rpath = a.out + ".questions.jsonl", a.out + ".cost.json", a.out + ".rejected"
    banned = {G.key(json.loads(l)["q"]) for l in open(a.eval, encoding="utf-8") if l.strip()}
    cli = boto3.client("bedrock-runtime", region_name=a.region, config=Config(
        retries={"max_attempts": 10, "mode": "adaptive"}, read_timeout=180, max_pool_connections=max(10, a.workers + 4)))
    lock, stop, t0 = threading.Lock(), threading.Event(), time.time()
    U = {"in": 0, "out": 0, "calls": 0, "err": 0}
    if os.path.exists(cpath): U.update(json.load(open(cpath)))
    cost = lambda: U["in"] / 1e6 * a.in_rate + U["out"] / 1e6 * a.out_rate

    def save_cost():
        with open(cpath + ".tmp", "w") as f: json.dump(U, f)
        os.replace(cpath + ".tmp", cpath)

    if cost() >= a.budget: print("BUDGET ALREADY REACHED: $%.2f" % cost(), flush=True); return
    cost0 = cost()

    def ask(system, user, temp, maxtok, need_end):
        if stop.is_set(): return None
        try:
            r = cli.converse(modelId=a.model, system=[{"text": system}], messages=[{"role": "user", "content": [{"text": user}]}],
                             inferenceConfig={"temperature": temp, "maxTokens": maxtok})
        except Exception as e:
            with lock:
                U["err"] += 1
                if U["err"] % 200 == 1: print("bedrock error #%d: %s" % (U["err"], str(e)[:160]), flush=True)
            return None
        u = r.get("usage", {})
        with lock:
            U["in"] += u.get("inputTokens", 0); U["out"] += u.get("outputTokens", 0); U["calls"] += 1
            if U["calls"] % 25 == 0: save_cost()
            if cost() >= a.budget and not stop.is_set(): stop.set(); save_cost(); print("BUDGET REACHED: $%.2f - stopping" % cost(), flush=True)
        if need_end and r.get("stopReason") != "end_turn": return None
        return "".join(c.get("text", "") for c in r["output"]["message"]["content"] if "text" in c).strip()

    # stage 1: questions, one prompt per language x topic x style (x language weight)
    jobs = []
    for code, (name, script, w) in G.LANGS.items():
        for ti, topic in enumerate(G.TOPICS):
            for si, style in enumerate(STYLES):
                for k in range(w):
                    jobs.append(("%s|%d|%d|%d" % (code, ti, si, k), code, name, topic, style, G.AUDIENCE[(ti + si + k * 3) % len(G.AUDIENCE)]))
    total_prompts = len(jobs)
    if a.limit_prompts: random.Random(7).shuffle(jobs); jobs = jobs[: a.limit_prompts]
    done = set()
    if os.path.exists(qpath):
        for l in open(qpath, encoding="utf-8"):
            if l.strip(): done.add(json.loads(l)["job"])
    todo = [j for j in jobs if j[0] not in done]
    print("stage 1: %d prompts in this run, %d already done, %d to go | spent so far $%.2f" % (len(jobs), len(jobs) - len(todo), len(todo), cost()), flush=True)
    qsys = "You write realistic questions that people type to an AI assistant. Output only a JSON list of strings."
    prog = {"s1": 0, "kept": 0}
    qf = open(qpath, "a", encoding="utf-8")

    def stage1(j):
        jid, code, name, topic, style, who = j
        t = ask(qsys, "Write %d different %s that %s might ask an AI assistant about: %s. Write every question in %s. "
                      "Make each question specific and natural, the way real people type, and do not number them. Return a JSON list of %d strings."
                      % (a.per, style, who, topic, name, a.per), 0.95, 1800, False)
        if t is None: return
        rec = json.dumps({"job": jid, "code": code, "topic": topic, "qs": G.parse_list(t)[: a.per]}, ensure_ascii=False)
        with lock:
            qf.write(rec + "\n"); qf.flush(); prog["s1"] += 1
            if prog["s1"] % 500 == 0: print("stage 1: %d/%d prompts | $%.2f | %.0f min" % (prog["s1"], len(todo), cost(), (time.time() - t0) / 60), flush=True)

    with ThreadPoolExecutor(a.workers) as ex: list(ex.map(stage1, todo))
    qf.close(); c1 = cost() - cost0
    if stop.is_set(): print("stopped in stage 1 (budget); run again with a higher --budget to resume", flush=True); return

    want = set(j[0] for j in jobs); qs, seen = {}, set()
    for l in open(qpath, encoding="utf-8"):
        if not l.strip(): continue
        r = json.loads(l)
        if r["job"] not in want: continue
        for q in r["qs"]:
            if not isinstance(q, str): continue
            k = G.key(q)
            if 8 <= len(q) <= 400 and k not in seen and k not in banned and G.lang_ok(q, r["code"]):
                seen.add(k); qs.setdefault(r["code"], deque()).append((r["code"], r["topic"], q))
    uniq = len(seen); pool, cap = [], int(a.target * 1.15)
    while any(qs.values()) and len(pool) < cap:
        for code in sorted(qs):
            if qs[code] and len(pool) < cap: pool.append(qs[code].popleft())

    # stage 2: answers
    answered, rejected, kept0 = set(), set(), 0
    if os.path.exists(a.out):
        for l in open(a.out, encoding="utf-8"):
            if l.strip(): answered.add(G.key(json.loads(l)["messages"][1]["content"])); kept0 += 1
    if os.path.exists(rpath):
        for l in open(rpath, encoding="utf-8"):
            if l.strip(): rejected.add(json.loads(l))
    todo2 = [it for it in pool if G.key(it[2]) not in answered and G.key(it[2]) not in rejected]
    prog["kept"] = kept0
    print("stage 1 done: %d unique questions | pool %d | %d answers already kept, %d to ask | spent $%.2f" % (uniq, len(pool), kept0, len(todo2), cost()), flush=True)
    teach = ("You are Fortloom, the AI assistant inside MILAN (milanlife.in). " + MILAN_FACTS + " Give a correct, helpful answer. "
             "Be clear and complete but not long: at most 8 short sentences, or up to 8 numbered steps, or a short code block with a short explanation. "
             "When the question needs reasoning or a calculation, show the key steps briefly, then the final answer. "
             "Reply only in %s. Do not mention today's date or the time. Never invent facts; if the question needs live data such as news, "
             "prices or weather, say briefly that live sources must be checked.")
    of, rf, t2, k2start = open(a.out, "a", encoding="utf-8"), open(rpath, "a", encoding="utf-8"), time.time(), kept0

    def stage2(item):
        code, topic, q = item
        if stop.is_set() or prog["kept"] >= a.target: return
        ans = ask(teach % G.LANGS[code][0], q, 0.3, 700, True)
        if ans is None: return
        ok = 10 <= len(ans) <= 3000 and "<think>" not in ans and G.lang_ok(ans, code)
        with lock:
            if ok and prog["kept"] < a.target:
                sysmsg = "You are Fortloom, the AI assistant built into MILAN (milanlife.in). Answer correctly and briefly.\nReply language: %s." % G.LANGS[code][0].split(" (")[0]
                of.write(json.dumps({"lang": code, "topic": topic, "teacher": a.model, "messages": [{"role": "system", "content": sysmsg},
                                     {"role": "user", "content": q}, {"role": "assistant", "content": ans}]}, ensure_ascii=False) + "\n"); of.flush()
                prog["kept"] += 1; n = prog["kept"]
                if n % 1000 == 0:
                    rate = (n - k2start) / max(1e-9, (time.time() - t2) / 60)
                    print("stage 2: %d/%d kept | $%.2f | %.0f answers/min | ~%.1f h left" % (n, a.target, cost(), rate, (a.target - n) / max(rate, 1e-9) / 60), flush=True)
            elif not ok:
                rf.write(json.dumps(G.key(q), ensure_ascii=False) + "\n"); rf.flush()

    with ThreadPoolExecutor(a.workers) as ex: list(ex.map(stage2, todo2))
    of.close(); rf.close(); save_cost(); c2 = cost() - cost0 - c1; k2 = prog["kept"] - kept0
    print("DONE: %d answers kept (target %d) | tokens in %d, out %d | calls %d, errors %d | total spent $%.2f (rates $%.2f/$%.2f per 1M, assumed)"
          % (prog["kept"], a.target, U["in"], U["out"], U["calls"], U["err"], cost(), a.in_rate, a.out_rate), flush=True)
    if a.limit_prompts and jobs and k2:
        est_q = uniq / len(jobs) * total_prompts
        proj = c1 / len(jobs) * total_prompts + c2 / k2 * a.target
        mins = (time.time() - t0) / 60
        print("PROJECTION for the full run: %d prompts -> ~%d unique questions (target %d) -> about $%.0f; this pilot took %.0f min for %d prompts and %d answers"
              % (total_prompts, est_q, a.target, proj, mins, len(jobs), k2), flush=True)


if __name__ == "__main__":
    main()
