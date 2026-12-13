"""Shared request helpers for the MiniCPM-V 4.7 1B harness check (A/B of official usage vs the game's).

Variants (env V47_MODE or the `mode` argument):
  base   : what the game sends: temperature 0, server defaults otherwise.
  rep    : greedy + the official repetition_penalty 1.03 (applied over the whole context, as HF does).
  samp   : the official instruct sampling: temperature 0.7, top_p 0.95, top_k 100, min_p 0,
           presence_penalty 0, repetition_penalty 1.03 (stochastic).
  think  : thinking ON. The GGUF template hard-disables it, so the steps are: render the prompt with the server's own
           template (/apply-template), swap the empty think block for an open "<think>\n" (exactly what the
           official HF template emits for enable_thinking=True), let the model think (greedy), close the
           block, then decode the answer under the same JSON schema / grammar via /completion.
  thinks : as think, but the official sampling during both phases.
Image layout (env V47_NL=1 or `nl=True`): insert "\n" text parts so the rendered prompt matches the official
  HF template, which joins content parts with "\n" (llama.cpp's flattening drops them).
"""
import base64
import json
import os
import re
import time

import httpx

BASE = os.environ.get("V47_BASE", "http://127.0.0.1:18470")
_client = httpx.Client(timeout=180)
_marker = None

GREEDY = {"temperature": 0}
REP = {"temperature": 0, "repeat_penalty": 1.03, "repeat_last_n": 8192}
OFFICIAL = {"temperature": 0.7, "top_p": 0.95, "top_k": 100, "min_p": 0.0, "presence_penalty": 0.0,
            "repeat_penalty": 1.03, "repeat_last_n": 8192}
SAMPLING = {"base": GREEDY, "rep": REP, "samp": OFFICIAL, "think": GREEDY, "thinks": OFFICIAL,
            "tools": GREEDY}
THINK_BUDGET = int(os.environ.get("V47_THINK_BUDGET", "400"))
STATS = {"think_tokens": [], "think_unclosed": 0}


def media_marker():
    global _marker
    if _marker is None:
        _marker = _client.get(f"{BASE}/props").json()["media_marker"]
    return _marker


def add_newlines(content):
    """[img, img, text] -> [img, "\n", img, "\n" + text]: the official template's join('\n')."""
    if not isinstance(content, list):
        return content
    out = []
    for i, part in enumerate(content):
        if i > 0:
            if part.get("type") == "text":
                part = {"type": "text", "text": "\n" + part["text"]}
            else:
                out.append({"type": "text", "text": "\n"})
        out.append(part)
    return out


def _images(messages):
    imgs = []
    for m in messages:
        if isinstance(m.get("content"), list):
            for p in m["content"]:
                if p.get("type") == "image_url":
                    url = p["image_url"]["url"]
                    imgs.append(url.split(",", 1)[1])
    return imgs


def chat(messages, schema=None, grammar=None, max_tokens=200, mode=None, nl=None):
    """Returns (content_str, info). info has secs, prompt_tokens, completion_tokens, think (if any)."""
    mode = mode or os.environ.get("V47_MODE", "base")
    nl = (os.environ.get("V47_NL") == "1") if nl is None else nl
    if nl:
        messages = [dict(m, content=add_newlines(m["content"])) for m in messages]
    t0 = time.perf_counter()
    if mode in ("think", "thinks"):
        return _think_chat(messages, schema, grammar, max_tokens, SAMPLING[mode], t0)
    body = {"messages": messages, "max_tokens": max_tokens, **SAMPLING[mode]}
    if grammar:
        body["grammar"] = grammar
    elif schema:
        body["response_format"] = {"type": "json_schema", "json_schema": {"schema": schema}}
    r = _client.post(f"{BASE}/v1/chat/completions", json=body)
    r.raise_for_status()
    j = r.json()
    return j["choices"][0]["message"]["content"], {
        "secs": time.perf_counter() - t0, "prompt_tokens": j["usage"]["prompt_tokens"],
        "completion_tokens": j["usage"]["completion_tokens"]}


def _completion(prompt, imgs, extra):
    p = {"prompt_string": prompt, "multimodal_data": imgs} if imgs else prompt
    r = _client.post(f"{BASE}/completion", json={"prompt": p, "cache_prompt": True, **extra})
    r.raise_for_status()
    return r.json()


def _think_chat(messages, schema, grammar, max_tokens, samp, t0):
    r = _client.post(f"{BASE}/apply-template", json={"messages": messages})
    r.raise_for_status()
    prompt = re.sub(r"<__media_[A-Za-z0-9]+__>", media_marker(), r.json()["prompt"])
    tail = "<think>\n\n</think>\n\n"
    assert prompt.endswith(tail), prompt[-80:]
    prompt = prompt[: -len(tail)] + "<think>\n"
    imgs = _images(messages)
    j1 = _completion(prompt, imgs, {"n_predict": THINK_BUDGET, "stop": ["</think>"], **samp})
    think = j1["content"]
    STATS["think_tokens"].append(j1.get("tokens_predicted", 0))
    if j1.get("stop_type") != "word":
        STATS["think_unclosed"] += 1
    prompt2 = prompt + think.rstrip("\n") + "\n</think>\n\n"
    extra = {"n_predict": max_tokens, **samp}
    if grammar:
        extra["grammar"] = grammar
    elif schema:
        extra["json_schema"] = schema
    j2 = _completion(prompt2, imgs, extra)
    return j2["content"], {"secs": time.perf_counter() - t0,
                           "prompt_tokens": j1.get("tokens_evaluated"),
                           "completion_tokens": j1.get("tokens_predicted", 0) + j2.get("tokens_predicted", 0),
                           "think": think}


def img_part_bytes(jpeg):
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()}}


def parse_json(raw):
    try:
        return json.loads(raw), False
    except Exception:  # llama.cpp's json grammar allows trailing whitespace; recover like presence_eval.py
        return {k: json.loads(v) for k, v in
                re.findall(r'"(\w+)"\s*:\s*("(?:[^"\\]|\\.)*"|true|false|-?\d+)', raw)}, True
