# backend/app.py
import os
import time
import random
import json
from datetime import datetime
from dotenv import load_dotenv
from flask import Flask, request, jsonify
from flask_cors import CORS

# AI + embeddings
try:
    from google import genai
except Exception:
    genai = None
import requests
import numpy as np
from sklearn.metrics.pairwise import cosine_similarity

# Firestore
import firebase_admin
from firebase_admin import credentials, firestore

# Load env
load_dotenv()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
FIREBASE_KEY_PATH = os.getenv("FIREBASE_KEY_PATH", "firebase_key.json")
DEFAULT_EMBED_MODEL = os.getenv("EMBED_MODEL", "gemini-embedding-001")
DEFAULT_GEN_MODEL = os.getenv("GEN_MODEL", "gemini-2.5-flash")
FLASK_PORT = int(os.getenv("FLASK_PORT", 5000))

if not GEMINI_API_KEY:
    raise SystemExit("Set GEMINI_API_KEY in .env")

# Initialize Firebase
if not firebase_admin._apps:
    if not os.path.exists(FIREBASE_KEY_PATH):
        raise SystemExit(f"Missing Firebase key file at {FIREBASE_KEY_PATH}")
    cred = credentials.Certificate(FIREBASE_KEY_PATH)
    firebase_admin.initialize_app(cred)

db = firestore.client()
app = Flask(__name__)
CORS(app)

# ----------------- Gemini helpers -----------------
def safe_generate_model_text(prompt: str, model: str = DEFAULT_GEN_MODEL, retries: int = 3):
    last_err = None
    for attempt in range(retries):
        try:
            if genai is not None:
                client = genai.Client(api_key=GEMINI_API_KEY)
                resp = client.models.generate_content(model=model, contents=prompt)
                text = getattr(resp, "text", None) or getattr(resp, "output_text", None)
                if text is None:
                    text = str(resp)
                return text
            else:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={GEMINI_API_KEY}"
                payload = {"contents": prompt}
                res = requests.post(url, json=payload, timeout=30)
                res.raise_for_status()
                j = res.json()
                text = ""
                if "candidates" in j:
                    for c in j.get("candidates", []):
                        parts = c.get("content", {}).get("parts") or []
                        for p in parts:
                            text += p.get("text", "")
                elif "output" in j:
                    text = j["output"]
                else:
                    text = json.dumps(j)
                return text
        except Exception as e:
            last_err = e
            time.sleep((2 ** attempt) + random.random())
    raise RuntimeError(f"Generation failed after retries: {last_err}")

def genai_embed(texts, model=DEFAULT_EMBED_MODEL):
    if not texts:
        return []
    if genai is not None:
        client = genai.Client(api_key=GEMINI_API_KEY)
        resp = client.models.embed_content(model=model, contents=texts)
        vecs = []
        for e in resp.embeddings:
            vals = getattr(e, "values", None) or getattr(e, "embedding", None) or e
            vecs.append(np.array(vals, dtype=float))
        return vecs
    raise RuntimeError("Embedding via REST is not implemented. Install google-genai python package.")

def clean_output(text: str) -> str:
    if not text:
        return ""
    bad_prefixes = ["Sure,", "Here is", "Here you go", "Okay, here's", "Certainly,", "Certainly —"]
    for p in bad_prefixes:
        if text.strip().startswith(p):
            text = text.strip()[len(p):].strip()
    lines = [l.rstrip() for l in text.splitlines()]
    cleaned = []
    last_blank = False
    for l in lines:
        if not l.strip():
            if not last_blank:
                cleaned.append("")
            last_blank = True
        else:
            cleaned.append(l)
            last_blank = False
    return "\n".join(cleaned).strip()

# ----------------- Chunking helpers -----------------
def split_text_chunks(text, chunk_size=300):
    words = text.split()
    chunks = []
    for i in range(0, len(words), chunk_size):
        chunks.append(" ".join(words[i:i+chunk_size]))
    return chunks

# Save lesson + auto generate chunks and embeddings
def save_lesson_to_firestore(topic: str, lesson_text: str, curriculum_tags=None):
    curriculum_tags = curriculum_tags or [t.lower() for t in topic.split()]
    cleaned = clean_output(lesson_text)

    # Full lesson embedding
    lesson_emb = None
    try:
        emb_arrs = genai_embed([cleaned])
        if emb_arrs:
            lesson_emb = emb_arrs[0].tolist()
    except Exception:
        lesson_emb = None

    # Chunking + embeddings
    chunks = split_text_chunks(cleaned)
    chunk_docs = []
    try:
        chunk_embs = genai_embed(chunks)
    except Exception:
        chunk_embs = [None]*len(chunks)
    for txt, emb in zip(chunks, chunk_embs):
        chunk_docs.append({"text": txt, "embedding": emb.tolist() if emb is not None else None})

    payload = {
        "topic": topic,
        "lesson_text": cleaned,
        "chunks": chunk_docs,
        "mcqs": [],
        "timestamp": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
        "curriculum_tags": curriculum_tags,
        "embedding": lesson_emb
    }
    db.collection("lessons").add(payload)

# ----------------- Flask endpoints -----------------
@app.route("/api/lesson", methods=["POST"])
def api_generate_lesson():
    data = request.json or {}
    topic = data.get("topic", "").strip()
    grade = data.get("grade", "Any")
    if not topic:
        return jsonify({"error": "Empty topic"}), 400

    lessons_docs = db.collection("lessons").where("topic", "==", topic).get()
    if lessons_docs:
        lesson_doc = lessons_docs[0].to_dict()
        lesson_text = lesson_doc.get("lesson_text", "")
        prompt = f"""
Refine the following lesson to suit a grade {grade} student.
Lesson:
{lesson_text}

Instructions:
- Keep the meaning intact
- Use simple, clear language appropriate for grade {grade}
- Keep the markdown structure (Intro, Key Points, Examples, Summary)
"""
        try:
            refined = safe_generate_model_text(prompt, model=DEFAULT_GEN_MODEL)
            clean = clean_output(refined)
        except Exception:
            clean = lesson_text
    else:
        base_prompt = f"""
You MUST follow this exact markdown structure in your output. Use simple, clear language suitable for the requested grade/level.

## 🌟 Introduction
(2-4 short paragraphs introducing the topic and its importance.)

## 📌 Key Learning Points
- Point 1
- Point 2
- Point 3

## 🧪 Examples
Provide 2 short examples with step-by-step explanation (if applicable).

## 📝 Summary
(1 short paragraph summarizing key takeaways.)

Target audience: {grade}
Topic: {topic}
"""
        try:
            raw = safe_generate_model_text(base_prompt, model=DEFAULT_GEN_MODEL)
            clean = clean_output(raw)
            save_lesson_to_firestore(topic=topic, lesson_text=clean, curriculum_tags=[grade])
        except Exception as e:
            return jsonify({"error": str(e)}), 500

    return jsonify({"lesson": clean})

# ----------------- Practice Endpoint -----------------
@app.route("/api/practice", methods=["POST"])
def api_generate_practice():
    data = request.json or {}
    topic = data.get("topic", "").strip()
    difficulty = data.get("difficulty", "Beginner")
    adapt_for = data.get("adapt_for", True)

    if not topic:
        return jsonify({"error": "Empty topic"}), 400

    prompt = f"""
Generate 5-10 multiple-choice questions for the topic "{topic}".
Follow these rules:

- Each question must have:
  * "problem": main problem text
  * "mcqs": a list of MCQs
       Each MCQ includes:
       - "q": the MCQ question
       - "options": 3–4 choices
       - "answer": correct choice

- Difficulty: {difficulty}
- If adapt_for=True, include beginner-friendly wording.

Return ONLY valid JSON. Use this format exactly:
[
  {{
    "problem": "Problem text here",
    "mcqs": [
      {{"q": "MCQ question text", "options": ["A","B","C"], "answer": "B"}}
    ]
  }}
]
"""

    try:
        raw = safe_generate_model_text(prompt, model=DEFAULT_GEN_MODEL)
        clean = clean_output(raw)

        # ---------------- Safe JSON parsing ----------------
        import re
        # Extract first JSON array from text
        match = re.search(r"(\[.*\])", clean, re.DOTALL)
        if not match:
            raise ValueError("AI did not return a valid JSON array")
        problems_json = json.loads(match.group(1))

        return jsonify({"problems_json": problems_json})

    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ----------------- Learning Path Endpoint -----------------
@app.route("/api/path", methods=["POST"])
def api_generate_path():
    data = request.json or {}
    subject = data.get("subject", "").strip()
    level = data.get("level", "Beginner")
    speed = data.get("speed", "Normal")
    weeks = int(data.get("weeks", 6))
    if not subject:
        return jsonify({"error": "Empty subject"}), 400

    prompt = f"""
Create a {weeks}-week personalized learning path for a {level} student learning "{subject}".
Learning speed: {speed}.
Output must be week-wise, numbered, with for each week:
- Topics
- Activities (practice & reading)
- Assessments
- Expected outcome / mastery goal
Keep each week concise (3-6 bullet points).
"""
    try:
        raw = safe_generate_model_text(prompt, model=DEFAULT_GEN_MODEL)
        clean = clean_output(raw)
        try:
            db.collection("learning_paths").add({
                "subject": subject,
                "level": level,
                "speed": speed,
                "weeks": weeks,
                "path": clean,
                "timestamp": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
            })
        except Exception:
            pass
        return jsonify({"path": clean})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ----------------- RAG Endpoint -----------------
@app.route("/api/rag", methods=["POST"])
def api_rag():
    data = request.json or {}
    question = data.get("question", "").strip()
    if not question:
        return jsonify({"error": "Empty question"}), 400

    lessons_docs = db.collection("lessons").get()
    chunks_texts = []
    chunks_embeddings = []
    chunk_refs = []

    for doc in lessons_docs:
        lesson = doc.to_dict()
        lesson_topic = lesson.get("topic", doc.id)
        chunks = lesson.get("chunks")
        # Auto-generate chunks if missing
        if not chunks and lesson.get("lesson_text"):
            text = lesson["lesson_text"]
            split_chunks = split_text_chunks(text)
            try:
                emb_chunks = genai_embed(split_chunks)
            except Exception:
                emb_chunks = [None]*len(split_chunks)
            chunks = [{"text": c, "embedding": e.tolist() if e is not None else None} for c, e in zip(split_chunks, emb_chunks)]
            db.collection("lessons").document(doc.id).update({"chunks": chunks})
        for c in chunks or []:
            txt = c.get("text")
            emb = c.get("embedding")
            if txt:
                chunks_texts.append(txt)
                chunks_embeddings.append(np.asarray(emb, dtype=float) if emb else None)
                chunk_refs.append(lesson_topic)

    # Generate question embedding
    try:
        q_emb_arr = genai_embed([question])[0]
        q_emb = np.asarray(q_emb_arr, dtype=float)
    except Exception:
        q_emb = None

    relevant_texts = []
    relevant_topics = []
    if q_emb is not None and any(e is not None for e in chunks_embeddings):
        expected_dim = q_emb.shape[0]
        valid_idxs, valid_embs = [], []
        for i, e in enumerate(chunks_embeddings):
            if e is None: continue
            if e.ndim == 1 and e.shape[0] == expected_dim:
                valid_idxs.append(i)
                valid_embs.append(e)
        if valid_embs:
            sims = cosine_similarity([q_emb], np.vstack(valid_embs))[0]
            pairs = sorted(zip(valid_idxs, sims), key=lambda x: x[1], reverse=True)
            for idx, sim in pairs[:5]:
                if sim >= 0.35:
                    relevant_texts.append(chunks_texts[idx])
                    relevant_topics.append(chunk_refs[idx])

    # Fallback keyword search
    if not relevant_texts:
        q_tokens = set([t for t in question.lower().split() if len(t) > 2])
        scored = []
        for txt, topic in zip(chunks_texts, chunk_refs):
            txt_tokens = set([t for t in txt.lower().split() if len(t) > 2])
            score = len(q_tokens.intersection(txt_tokens))
            if score > 0:
                scored.append((score, txt, topic))
        for _, txt, topic in sorted(scored, key=lambda x: x[0], reverse=True)[:5]:
            relevant_texts.append(txt)
            relevant_topics.append(topic)

    # Build prompt for LLM
    if relevant_texts:
        context = "\n\n---\n\n".join(relevant_texts)
        prompt = f"""
You are an educational assistant. Use the following retrieved lesson chunks to answer the user's question precisely and cite which lesson topic you used.

Context:
{context}

Question: {question}

Answer concisely, step-by-step as needed, and at the end include "Sources used:" with lesson topic names.
"""
    else:
        prompt = f"Answer the question clearly and concisely:\n\nQuestion: {question}"

    try:
        raw = safe_generate_model_text(prompt, model=DEFAULT_GEN_MODEL)
        answer = clean_output(raw)
        try:
            db.collection("performance").add({
                "topic": "rag_query",
                "activity_type": "rag_qna",
                "score": 0.0,
                "details": {"question": question, "retrieved": len(relevant_texts)},
                "timestamp": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
            })
        except Exception:
            pass
        return jsonify({"answer": answer, "retrieved": relevant_texts, "topics": relevant_topics})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ----------------- Chat Endpoint -----------------
@app.route("/api/chat", methods=["POST"])
def api_chat():
    data = request.json or {}
    user_msg = data.get("message", "").strip()
    history = data.get("history", [])
    if not user_msg:
        return jsonify({"error": "Empty message"}), 400

    history_snippet = "\n".join(
        [f"User: {m['text']}" if m["role"] == "user" else f"Tutor: {m['text']}" 
         for m in (history[-6:] if history else [])]
    )
    tutor_prompt = f"""
You are an expert, adaptive tutor for students. Your goal is to provide helpful, clear, and supportive guidance. Follow these instructions carefully:

1. Always answer the student's latest question in a step-by-step and easy-to-understand manner.
2. If the student seems to misunderstand a concept, provide 1-2 short remediation exercises or hints.
3. Offer a follow-up question or challenge to reinforce learning, without giving away the full solution.
4. Keep explanations concise, precise, and educational.
5. Respond in **markdown**, so headings, lists, and code/math can be displayed properly.

Conversation history:
{history_snippet}

User's latest message: {user_msg}

Respond in markdown. Keep content educational and supportive.
"""
    try:
        raw = safe_generate_model_text(tutor_prompt, model=DEFAULT_GEN_MODEL)
        resp = clean_output(raw)
        try:
            db.collection("performance").add({
                "topic": "tutor_interaction",
                "activity_type": "chat",
                "score": 0.0,
                "details": {"last_user_msg": user_msg},
                "timestamp": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
            })
        except Exception:
            pass
        return jsonify({"reply": resp})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ----------------- Health / Home -----------------
@app.route("/", methods=["GET"])
def home():
    return jsonify({"message": "Backend is running"})

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"})

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=FLASK_PORT, debug=True)
