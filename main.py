import os
import json
import base64
import tempfile
from io import BytesIO
from pathlib import Path
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Form, UploadFile, File, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from groq import Groq
from gtts import gTTS
from pypdf import PdfReader
from qdrant_client import QdrantClient
from qdrant_client.models import VectorParams, Distance
import uvicorn

# ---------------------------------------------------------------------------
# 1. ENVIRONMENT & CONFIGURATION
# ---------------------------------------------------------------------------
env_path = Path(__file__).resolve().parent / ".env"
load_dotenv(dotenv_path=env_path)

groq_api_key = os.getenv("GROQ_API_KEY")
if not groq_api_key:
    raise ValueError(
        f"GROQ_API_KEY not found! Please verify that your .env file exists at '{env_path}' "
        "and contains GROQ_API_KEY=gsk_..."
    )

# Active Groq model identifier
PRIMARY_MODEL = "openai/gpt-oss-120b"

HR_QUESTIONS = [
    "To start with, could you tell me a little about yourself?",
    "That's interesting! What makes you feel you're a good fit for this role?",
    "Sounds good! What would you say are your biggest strengths, "
    "and is there anything you're currently working to improve?",
    "That's a good point! What interests you most about joining our company?",
    "Glad to hear that! Looking ahead, where would you like to see yourself "
    "in the next five years?",
    "Great! Let's talk about your problem-solving skills. "
    "Can you share a challenge you faced in one of your projects "
    "and how you managed to overcome it?",
]

HR_SCORECARD_CRITERIA = {
    "communication_skills": 25,
    "confidence_and_clarity": 15,
    "self_awareness": 15,
    "career_goals_and_ambition": 15,
    "company_and_role_interest": 15,
    "problem_solving_and_attitude": 15,
}

HR_SCORECARD_SECTIONS = [
    "overall_score",
    "criteria_scores",
    "strengths",
    "areas_for_improvement",
    "overall_feedback",
    "hr_recommendation",
]

WHISPER_FILLER_NOISE = {"thank you", "thanks", "you", "bye", "uh", "um", "."}


def build_greeting_message(name: str) -> str:
    return (
        f"Hello {name}! Good morning. I'm Sarah from the HR team. "
        f"How are you doing today? Let's get started. {HR_QUESTIONS[0]}"
    )


def build_closing_message(name: str) -> str:
    return (
        f"Thank you for your time, {name}. It was really nice speaking with you "
        "and learning more about your experience. I'll review your interview "
        "and share the feedback with the hiring team. We'll get in touch with you "
        "regarding the next steps in the selection process. Have a wonderful day!"
    )


def text_to_audio_base64(text: str) -> str:
    try:
        tts = gTTS(text=text, lang="en", slow=False)
        fp = BytesIO()
        tts.write_to_fp(fp)
        fp.seek(0)
        return base64.b64encode(fp.read()).decode("utf-8")
    except Exception as e:
        print(f"gTTS Audio Generation Error: {e}")
        return ""

# ---------------------------------------------------------------------------
# 2. APPLICATION INITIALIZATION
# ---------------------------------------------------------------------------
app = FastAPI(
    title="Single-Round Interactive HR AI Interviewer",
    description="Full setup platform with Job Description & PDF Resume uploaders.",
    version="1.6.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

STATIC_DIR = Path(__file__).resolve().parent


@app.get("/")
async def serve_ui():
    return FileResponse(STATIC_DIR / "client_test.html")


@app.get("/style.css")
async def serve_css():
    return FileResponse(STATIC_DIR / "style.css")


@app.get("/script.js")
async def serve_js():
    return FileResponse(STATIC_DIR / "script.js")

groq_client = Groq(api_key=groq_api_key)

qdrant_client = QdrantClient(":memory:")
try:
    qdrant_client.create_collection(
        collection_name="hr_context",
        vectors_config=VectorParams(size=384, distance=Distance.COSINE)
    )
except Exception:
    pass


class ScorecardRequest(BaseModel):
    transcript: list

# ---------------------------------------------------------------------------
# 3. CONTEXT & FILE UPLOAD ENDPOINT (/api/upload-context)
# ---------------------------------------------------------------------------
@app.post("/api/upload-context")
async def upload_context(
    candidate_name: str = Form("Candidate"),
    job_description: str = Form(...),
    resume_text: str = Form(""),
    resume_file: UploadFile = File(None)
):
    extracted_resume = resume_text.strip()

    if resume_file:
        try:
            pdf_bytes = await resume_file.read()
            pdf_reader = PdfReader(BytesIO(pdf_bytes))
            extracted_pages = []
            for page in pdf_reader.pages:
                text = page.extract_text()
                if text:
                    extracted_pages.append(text)

            pdf_text = "\n".join(extracted_pages).strip()
            if pdf_text:
                extracted_resume = f"{pdf_text}\n\n{extracted_resume}".strip()
        except Exception as e:
            print(f"PDF Extraction Error: {e}")

    if not extracted_resume:
        extracted_resume = "No resume details provided."

    return {
        "status": "success",
        "message": "Interview setup context processed successfully.",
        "candidate_name": candidate_name,
        "resume_context": extracted_resume,
        "job_description": job_description
    }

# ---------------------------------------------------------------------------
# 4. LIVE HR WEBSOCKET INTERVIEW ENDPOINT (/ws/interview)
# ---------------------------------------------------------------------------
@app.websocket("/ws/hr-interview")
@app.websocket("/ws/interview")
async def hr_interview_websocket(websocket: WebSocket):
    await websocket.accept()

    try:
        init_data = await websocket.receive_json()
    except Exception as e:
        print(f"Handshake error: {e}")
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    candidate_name = init_data.get("candidate_name", "Candidate").strip() or "Candidate"

    first_text = build_greeting_message(candidate_name)
    await websocket.send_json({
        "interviewer_text": first_text,
        "user_transcript": "",
        "audio_b64": text_to_audio_base64(first_text),
        "question_number": 1,
        "total_questions": len(HR_QUESTIONS),
    })
    question_index = 1  # next question to ask

    try:
        while True:
            message = await websocket.receive()

            if message.get("type") == "websocket.disconnect":
                break

            user_text = ""
            from_audio = False

            if message.get("bytes"):
                from_audio = True
                raw_audio = message["bytes"]
                temp_path = None
                try:
                    with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as temp_audio:
                        temp_audio.write(raw_audio)
                        temp_path = temp_audio.name

                    whisper_prompt = (
                        f"HR screening interview with {candidate_name}. "
                        "Terms: FastAPI, Python, RAG, Qdrant, LangGraph, Docker, "
                        "AWS, GCP, SQL, API, microservices, notice period, CTC."
                    )
                    with open(temp_path, "rb") as file:
                        transcription = groq_client.audio.transcriptions.create(
                            file=("audio.webm", file.read()),
                            model="whisper-large-v3-turbo",
                            language="en",
                            prompt=whisper_prompt,
                            temperature=0.0,
                        )
                    user_text = (transcription.text or "").strip()
                finally:
                    if temp_path and os.path.exists(temp_path):
                        try:
                            os.remove(temp_path)
                        except OSError:
                            pass

            elif message.get("text"):
                try:
                    data = json.loads(message["text"])
                    user_text = (data.get("user_text") or "").strip()
                except json.JSONDecodeError:
                    user_text = ""

            if not user_text:
                continue

            if from_audio and user_text.lower().strip(".!?") in WHISPER_FILLER_NOISE:
                await websocket.send_json({
                    "user_transcript": "",
                    "stt_warning": "Could not hear clear speech. Please try recording again or type your answer."
                })
                continue

            if question_index < len(HR_QUESTIONS):
                reply_text = HR_QUESTIONS[question_index]
                current_q = question_index + 1
                question_index += 1
                await websocket.send_json({
                    "interviewer_text": reply_text,
                    "user_transcript": user_text if from_audio else "",
                    "audio_b64": text_to_audio_base64(reply_text),
                    "question_number": current_q,
                    "total_questions": len(HR_QUESTIONS),
                })
            else:
                closing_text = build_closing_message(candidate_name)
                await websocket.send_json({
                    "interviewer_text": closing_text,
                    "user_transcript": user_text if from_audio else "",
                    "audio_b64": text_to_audio_base64(closing_text),
                    "done": True,
                })
                break

    except WebSocketDisconnect:
        print(f"Session disconnected for {candidate_name}.")
    except Exception as e:
        print(f"Error in WebSocket session: {e}")
        try:
            await websocket.close()
        except RuntimeError:
            pass

# ---------------------------------------------------------------------------
# 5. HR EVALUATION SCORECARD GENERATOR (/api/hr/generate-scorecard)
# ---------------------------------------------------------------------------
@app.post("/api/hr/generate-scorecard")
async def generate_scorecard(payload: ScorecardRequest):
    if not payload.transcript:
        raise HTTPException(status_code=400, detail="Transcript cannot be empty.")

    criteria_list = "\n".join(
        f"- {k} (weight: {w}%): score from 0 to 100"
        for k, w in HR_SCORECARD_CRITERIA.items()
    )

    eval_prompt = f"""
    Below is a transcript of an HR screening interview.
    Each item has a "role" (assistant = interviewer, user = candidate) and "text".
    {json.dumps(payload.transcript, indent=2)}

    Evaluate the candidate strictly based on their answers.
    Score each criterion from 0 to 100 (whole numbers):
    {criteria_list}

    Return ONLY a valid JSON object containing these exact keys:
    {{
      "overall_score": 78,
      "criteria_scores": {{
        "communication_skills": 80,
        "confidence_and_clarity": 75,
        "self_awareness": 75,
        "career_goals_and_ambition": 80,
        "company_and_role_interest": 80,
        "problem_solving_and_attitude": 75
      }},
      "strengths": ["concise strength 1", "concise strength 2"],
      "areas_for_improvement": ["concise area 1", "concise area 2"],
      "overall_feedback": "2-3 sentence summary of the candidate's HR performance.",
      "hr_recommendation": "Strong Hire / Hire / Follow-up / No Hire"
    }}
    """

    try:
        response = groq_client.chat.completions.create(
            model=PRIMARY_MODEL,
            messages=[{"role": "user", "content": eval_prompt}],
            response_format={"type": "json_object"}
        )
        raw = json.loads(response.choices[0].message.content)

        raw_criteria = raw.get("criteria_scores", {})
        criteria_scores = {}
        weighted_sum = 0.0
        total_weight = sum(HR_SCORECARD_CRITERIA.values())

        for key, weight in HR_SCORECARD_CRITERIA.items():
            try:
                score = max(0, min(100, int(round(float(raw_criteria.get(key, 0))))))
            except (TypeError, ValueError):
                score = 0
            criteria_scores[key] = score
            weighted_sum += score * weight

        overall_score = int(round(weighted_sum / total_weight)) if total_weight else 0

        strengths = raw.get("strengths", [])
        if not isinstance(strengths, list):
            strengths = [str(strengths)]

        areas = raw.get("areas_for_improvement", [])
        if not isinstance(areas, list):
            areas = [str(areas)]

        result = {
            "overall_score": overall_score,
            "criteria_scores": criteria_scores,
            "strengths": strengths,
            "areas_for_improvement": areas,
            "overall_feedback": str(raw.get("overall_feedback", "")),
            "hr_recommendation": str(raw.get("hr_recommendation", "Follow-up")),
        }

        return {section: result[section] for section in HR_SCORECARD_SECTIONS}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Scorecard generation error: {str(e)}")

# ---------------------------------------------------------------------------
# 6. SERVER EXECUTION BLOCK
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)