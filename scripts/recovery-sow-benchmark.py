#!/usr/bin/env python3
"""Headless reference-engine probe, NOT a native-app paired benchmark.

Imports SoW's own stage and prompt modules. All fixture data and provider
transport are injected; no reference settings, credentials, or files are read.
"""
import argparse
import asyncio
import copy
import importlib.util
import json
import logging
import os
from pathlib import Path
import platform
import random
import subprocess
import sys
import tempfile
import time
import types
import urllib.request

MODEL = "qwen3.5:4b-q4_K_M"
BASE_URL = "http://127.0.0.1:11434"
PLAYER = "Март"
OPENING = "В комнате тихо. За окном шумит дождь."
SETTING = "Комната, за окном идёт дождь. Кая и Кор стоят у окна."
CARDS = {
    "Кая": "Молодая женщина, подруга Кор. Дерзкая, перебивает, скрывает тревогу за Кор за колкостями. Хочет убедить Кор остаться в безопасности. Не признаётся в заботе легко.",
    "Кор": "Молодая женщина, подруга Каи. Грустная и упрямая. Хочет сама решать, куда идти. Воспринимает контроль как недоверие. Ценит честные извинения, но не меняет отношение мгновенно.",
}
SCENES = {
    "single": (["Кая"], [
        "Кая, почему ты не хочешь выходить под дождь?",
        "Пожалуйста, остановись. Теперь я сам решу, что делать дальше; дождись моего решения.",
    ]),
    "group": (["Кая", "Кор"], [
        "Кая, Кор, поговорите друг с другом: Кор хочет уйти одна под дождь, а Кая против. Я пока послушаю.",
        "Кая, Кор говорит, что ей больно от твоего недоверия. Объясни, чего ты боишься.",
    ]),
    "continuity": (["Кая", "Кор"], [
        "Я оставил запасной ключ в синей чашке на подоконнике. Не забудьте.",
        "Кая, спроси Кор, почему она хочет уйти одна.",
        "Кор, если мы уйдём, где искать запасной ключ?",
    ]),
}


def git(path, *args):
    return subprocess.check_output(["git", "-C", str(path), *args], text=True).strip()


def module(name, **values):
    m = types.ModuleType(name)
    vars(m).update(values)
    sys.modules[name] = m
    return m


def missing(*_args, **_kwargs):
    raise RuntimeError("Disabled dependency unexpectedly used in isolated benchmark")


def load_reference(path, provider, context_size, max_tokens):
    # Prevent loading the reference app's on-disk configuration or external
    # provider implementations. No module top-level configuration side effects.
    class Settings:
        def get_main_setting(self, key):
            return {
                "max_tokens": max_tokens, "context_size": context_size,
                "soul_memory": False, "soul_stage_reasoning_effort": "none",
            }.get(key)

        def load_configuration(self):
            return {"user_data": {}}

    class Characters:
        def load_configuration(self):
            return {"character_list": {
                name: {"character_information": profile} for name, profile in CARDS.items()
            }}

    sys.dont_write_bytecode = True
    sys.path.insert(0, str(path))
    module("app.configuration.configuration", ConfigurationSettings=Settings,
           ConfigurationCharacters=Characters, ConfigurationAPI=Settings)
    module("app.utils.ai_clients.ai_factory",
           AIFactory=types.SimpleNamespace(get_provider=lambda _: provider))
    module("app.utils.embedding_provider", get_embedder=missing)
    limitations = []
    # PromptEngine handles encoder initialization failure; SoulStage has its
    # own fallback heuristic. Do not substitute fabricated token counts.
    if importlib.util.find_spec("tiktoken") is None:
        module("tiktoken", get_encoding=missing, encoding_for_model=lambda _: None)
        limitations.append("tiktoken unavailable: PromptEngine counts zero for budgeting; SoulStage uses char/4 fallback")
    if importlib.util.find_spec("sklearn") is None:
        module("sklearn")
        module("sklearn.metrics")
        module("sklearn.metrics.pairwise", cosine_similarity=missing)
        limitations.append("sklearn unavailable: disabled semantic recall path")
    from app.utils.ai_clients import soul_stage_engine as stage
    if limitations and any("tiktoken" in item for item in limitations):
        stage._HAS_TIKTOKEN = False
    return stage, limitations


class Provider:
    def __init__(self, dry_run, context_size, seed, temperature):
        self.dry_run = dry_run
        self.context_size = context_size
        self.seed = seed
        self.temperature = temperature
        self.requests = []
        self.scene = ""
        self.turn = 0
        self.actors = []
        self.character = None

    async def generate_stream(self, messages, **kwargs):
        system = messages[0]["content"]
        if self.character:
            purpose = "character"
        elif system.startswith("[SOUL STAGE — GAME MASTER PLANNER]"):
            purpose = "planner"
        elif system.startswith("[SOUL STAGE — NARRATOR]"):
            purpose = "narrator"
        elif system.startswith("[SOUL STAGE — ROUTING]"):
            purpose = "routing"
        elif system.startswith("[SOUL STAGE — MEMORY COMPRESSION]"):
            purpose = "summary"
        else:
            purpose = "npc"
        body = {
            "model": MODEL, "messages": messages, "stream": True, "think": False,
            "options": {
                "num_ctx": self.context_size, "num_predict": kwargs["max_tokens"],
                "temperature": self.temperature, "seed": self.seed,
            },
        }
        if kwargs.get("stop"):
            body["options"]["stop"] = kwargs["stop"]
        record = {"scene": self.scene, "turn": self.turn, "purpose": purpose,
                  "actor": self.character, "request": copy.deepcopy(body),
                  "native_kwargs": kwargs, "content": "", "usage": None,
                  "first_content_s": None, "complete": False}
        self.requests.append(record)
        start = time.monotonic()
        try:
            if self.dry_run:
                # Only tests flow, accounting and callbacks, never model quality.
                if purpose == "planner":
                    next_actor = "PLAYER" if self.scene == "single" and self.turn == 2 else self.actors[0]
                    chunk = json.dumps({"next_actor": next_actor, "narration_plan": "Rain."})
                elif purpose == "routing":
                    next_actor = self.actors[1] if self.scene == "group" and self.turn == 1 else "PLAYER"
                    chunk = json.dumps({"next_actor": next_actor})
                else:
                    chunk = "Синтетический ответ."
                record["content"] = chunk
                record["first_content_s"] = time.monotonic() - start
                yield chunk
                record["complete"] = True
                return
            req = urllib.request.Request(BASE_URL + "/api/chat", data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=900) as response:
                for line in response:
                    row = json.loads(line)
                    if row.get("error"):
                        raise RuntimeError(row["error"])
                    chunk = row.get("message", {}).get("content", "")
                    if chunk:
                        if record["first_content_s"] is None:
                            record["first_content_s"] = time.monotonic() - start
                        record["content"] += chunk
                        yield chunk
                    if row.get("done"):
                        record["usage"] = {key: row.get(key) for key in (
                            "prompt_eval_count", "eval_count", "total_duration",
                            "load_duration", "prompt_eval_duration", "eval_duration", "done_reason",
                        )}
                        record["complete"] = True
            if not record["complete"]:
                raise RuntimeError("Incomplete provider stream")
        except Exception as exc:
            record["error"] = str(exc)
            raise
        finally:
            record["elapsed_s"] = time.monotonic() - start


async def run_scene(stage, provider, scene_name, context_size, max_tokens):
    actors, actions = SCENES[scene_name]
    provider.scene, provider.actors = scene_name, actors
    engine = stage.PromptEngine()
    orchestrator = stage.SoulStageOrchestrator(
        prompt_engine=engine,
        context_window=stage.SoulStageContextWindow(model_name=MODEL, max_context=context_size),
    )
    orchestrator.max_actor_depth = 2
    orchestrator.world_state.world_context = SETTING
    transcript = [{"role": "narrator", "actor": "NARRATOR", "content": OPENING}]
    errors, timings = [], []
    narrator = ""

    async def noop(*args):
        pass

    async def error(msg):
        errors.append(msg)

    async def narrator_chunk(chunk):
        nonlocal narrator
        narrator += chunk

    async def narrator_done():
        nonlocal narrator
        if narrator.strip():
            transcript.append({"role": "narrator", "actor": "NARRATOR", "content": narrator})
        narrator = ""

    async def char_done(actor, content):
        transcript.append({"role": "char", "actor": actor, "content": content})

    async def npc_done(actor, content):
        transcript.append({"role": "npc", "actor": actor, "content": content})

    async def character_stream(actor, history, message, user, description):
        messages, _ = engine.build_system_prompt_blocks(actor, user, description, history, message)
        provider.character = actor
        try:
            async for chunk in provider.generate_stream(messages, max_tokens=max_tokens):
                yield chunk
        finally:
            provider.character = None

    for i, action in enumerate(actions, 1):
        provider.turn = i
        history = []
        for item in transcript[-30:]:
            role, who, content = item["role"], item["actor"], item["content"]
            label = {"player": f"PLAYER ({who})", "char": who,
                     "narrator": "NARRATOR", "npc": f"NPC {who}"}[role]
            history.append({"role": "user" if role == "player" else "assistant",
                            "content": f"[{label}]: {content}"})
        transcript.append({"role": "player", "actor": PLAYER, "content": action})
        begin = time.monotonic()
        first = None

        async def public_first(*args):
            nonlocal first
            if args[-1].strip() and first is None:
                first = time.monotonic() - begin

        async def observed_narrator(chunk):
            await public_first(chunk)
            await narrator_chunk(chunk)

        await orchestrator.run_turn(
            action, actors, "Local LLM", history, PLAYER, "", character_stream,
            observed_narrator, narrator_done, noop, public_first, char_done, noop,
            public_first, npc_done, noop, error,
        )
        # Actual reference memory synchronization entry point, disabled per
        # configuration. Stage world-state summarization remains active.
        await orchestrator.sync_party_memory("Local LLM", actors, [
            {"role": row["role"], "actor_name": row["actor"], "content": row["content"]}
            for row in transcript
        ], PLAYER)
        timings.append({"turn": i, "elapsed_s": time.monotonic() - begin,
                        "first_public_content_s": first})
        if errors:
            break
    return {"scene": scene_name, "transcript": transcript, "errors": errors, "timings": timings,
            "state": orchestrator.serialize_scene_state()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, default=Path(__file__).resolve().parents[2] / "Soul-of-Waifu")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--scene", choices=SCENES, action="append")
    parser.add_argument("--dry-run", action="store_true", help="synthetic transport, never contacts Ollama")
    parser.add_argument("--context-size", type=int, default=8192)
    parser.add_argument("--max-tokens", type=int, default=2048)
    parser.add_argument("--temperature", type=float, default=0)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    args.reference = args.reference.resolve()
    args.output = args.output.resolve()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    root = Path(__file__).resolve().parents[1]
    random.seed(args.seed)
    logging.basicConfig(level=logging.WARNING)
    provider = Provider(args.dry_run, args.context_size, args.seed, args.temperature)
    report = {
        "mode": "synthetic" if args.dry_run else "real-headless-stage",
        "host": platform.platform(), "python": sys.version,
        "reference_revision": git(args.reference, "rev-parse", "HEAD"),
        "reference_status": git(args.reference, "status", "--porcelain"),
        "rtw_revision": git(root, "rev-parse", "HEAD"),
        "rtw_status": git(root, "status", "--porcelain"),
        "model": MODEL, "endpoint": BASE_URL, "scenes": [],
    }
    if not args.dry_run:
        with urllib.request.urlopen(BASE_URL + "/api/tags", timeout=10) as response:
            found = next((m for m in json.load(response)["models"] if m["name"] == MODEL), None)
        if not found:
            parser.error(f"Model {MODEL} not installed; no attempt made to pull")
        report["model_details"] = found
    try:
        with tempfile.TemporaryDirectory(prefix="sow-benchmark-") as scratch:
            os.chdir(scratch)
            stage, limitations = load_reference(args.reference, provider, args.context_size, args.max_tokens)
            report["limitations"] = [
                "No GUI, native import or live user config. Profiles injected directly.",
                "Soul Memory and NPC semantic recall disabled; Stage world summaries and planner state remain active.",
                "All scenes use Stage, not native single-character chat.",
                "Two NPC/character turns maximum; narrator and bridge narration not included in cap.",
                "Transport forces shared temperature, seed, context and thinking; native output ceilings preserved.",
                *limitations,
            ]
            for scene in args.scene or SCENES:
                report["scenes"].append(asyncio.run(run_scene(stage, provider, scene, args.context_size, args.max_tokens)))
    finally:
        report["requests"] = provider.requests
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    if any(scene["errors"] for scene in report["scenes"]):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
