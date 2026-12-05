import asyncio
import json
import logging
import os
import re
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.metrics.pairwise import cosine_similarity

from priority_model import predict_priority
from google import genai
from google.genai import types


# =========================================================
# CONFIGURATION
# =========================================================

load_dotenv(Path(__file__).with_name(".env"))

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("civic-ai-service")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv(
    "GEMINI_MODEL",
    "gemini-3.8-flash",
).strip()

gemini_client = (
    genai.Client(api_key=GEMINI_API_KEY)
    if GEMINI_API_KEY
    else None
)

ALLOWED_IMAGE_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
}

MAX_IMAGE_BYTES = 5 * 1024 * 1024

ALLOWED_CATEGORIES = {
    "ROAD_DAMAGE",
    "GARBAGE",
    "STREETLIGHT",
    "WATER_LEAKAGE",
    "DRAINAGE",
    "TRAFFIC",
    "OTHER",
}

app = FastAPI(title="Civic Issue AI Service")


# =========================================================
# TEXT CLASSIFICATION MODEL
# =========================================================
# This is a prototype classifier trained on starter examples.
# Confidence scores are model scores, not validated
# real-world accuracy measurements.
# =========================================================

EXAMPLES = {
    "ROAD_DAMAGE": [
        "large pothole on the road",
        "road has a huge pothole",
        "damaged road surface near school",
        "deep potholes along the main street",
        "asphalt is cracked and breaking apart",
        "road has many holes after rain",
        "broken pavement makes vehicles swerve",
        "uneven road surface is damaging cars",
        "road surface collapsed near the junction",
        "large pothole outside the college entrance",
        "damaged tarmac on the residential road",
        "cracked asphalt with dangerous gaps",
        "a section of road has caved in",
        "potholes are causing problems for motorists",
    ],
    "GARBAGE": [
        "garbage dumped on the street",
        "trash is piling up outside houses",
        "municipal waste has not been collected",
        "overflowing rubbish bin near the park",
        "plastic waste scattered on the sidewalk",
        "garbage bags left on the public road",
        "waste collection has not happened for days",
        "foul smelling rubbish at the bus stop",
        "public dustbin is overflowing",
        "household garbage left in an open area",
        "litter is covering the public space",
        "uncollected waste is attracting pests",
        "illegal dumping of garbage in a vacant plot",
        "food waste scattered around the bins",
    ],
    "STREETLIGHT": [
        "street light is not working at night",
        "broken lamp post leaves the street dark",
        "streetlights flicker and turn off",
        "no lighting on the residential road at night",
        "damaged street lamp near the crossing",
        "street light bulb has fused",
        "several lamps along the street are not illuminating",
        "dark footpath because lights are broken",
        "streetlight pole is damaged and unlit",
        "public road has no working lamps",
        "light fixture on the municipal pole is broken",
        "street light remains off after sunset",
        "lamp post sparks intermittently",
        "street lighting failed near the bus stop",
    ],
    "WATER_LEAKAGE": [
        "water pipe is leaking onto the road",
        "burst pipeline is flooding the lane",
        "clean water leaking from a municipal pipe",
        "water pouring from a broken pipe",
        "continuous leak at the public water connection",
        "damaged water supply pipeline",
        "water main burst near the houses",
        "puddle caused by a leaking water pipe",
        "leaking pipe is wasting drinking water",
        "water escaping from an underground pipe",
        "water supply pipe broken outside the building",
        "municipal pipeline is spraying water",
        "water leaking from a valve on the water line",
        "large water leak near the roadside tap",
    ],
    "DRAINAGE": [
        "drain is overflowing near houses",
        "blocked drainage is causing flooding",
        "stormwater drain is clogged with rubbish",
        "sewage spilling from a manhole",
        "rainwater is not draining from the street",
        "open drain is blocked by mud",
        "dirty drain water flowing onto the pavement",
        "sewer line is overflowing",
        "standing dirty water due to a blocked drain",
        "manhole overflowing after rain",
        "storm drain is filled with garbage",
        "foul sewage backed up on the residential road",
        "waterlogging caused by a blocked storm drain",
        "the roadside gutter is blocked and overflowing",
    ],
    "TRAFFIC": [
        "traffic signal is broken",
        "traffic lights are not working at the junction",
        "damaged road sign at the intersection",
        "missing stop sign near the school",
        "pedestrian crossing signal is not working",
        "broken traffic signal causing congestion",
        "street signs are unreadable",
        "traffic light stuck on red",
        "no working signal at the busy crossing",
        "damaged signboard directing traffic",
        "broken speed limit sign",
        "junction signal keeps flashing incorrectly",
        "lane markings disappeared at the intersection",
        "signal pole damaged after an accident",
    ],
    "OTHER": [
        "broken bench in the public park",
        "fallen tree blocking the walking path",
        "stray dogs roaming in the playground",
        "public toilet facility is damaged",
        "broken playground equipment in the park",
        "damaged bench at the bus shelter",
        "water fountain in the park is broken",
        "public garden fence is damaged",
        "abandoned vehicle occupying a public area",
        "damaged equipment in the public park",
        "dead animal near the public walkway",
        "community facility door is broken",
        "public seating area has been vandalized",
        "the public park gate is damaged",
    ],
}

texts = [
    example
    for category, examples in EXAMPLES.items()
    for example in examples
]

labels = [
    category
    for category, examples in EXAMPLES.items()
    for _ in examples
]

model = Pipeline([
    (
        "tfidf",
        TfidfVectorizer(
            lowercase=True,
            strip_accents="unicode",
            ngram_range=(1, 2),
            sublinear_tf=True,
        ),
    ),
    (
        "classifier",
        LogisticRegression(
            max_iter=2000,
            class_weight="balanced",
            random_state=42,
        ),
    ),
])

model.fit(texts, labels)


# =========================================================
# HEALTH CHECK
# =========================================================

@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "civic-ai-service",
    }


# =========================================================
# TEXT-BASED ISSUE CLASSIFICATION
# =========================================================

class IssueRequest(BaseModel):
    description: str = Field(min_length=1)


@app.post("/predict")
def predict_issue(request: IssueRequest):
    description = request.description.strip()

    if not description:
        return {
            "category": "OTHER",
            "confidence": 0.0,
        }

    probabilities = model.predict_proba([description])[0]
    category = model.predict([description])[0]

    return {
        "category": category,
        "confidence": round(float(max(probabilities)), 4),
    }


# =========================================================
# PRIORITY PREDICTION
# =========================================================

class PriorityRequest(BaseModel):
    category_id: int
    citizen_severity: int
    description_length: int


@app.post("/priority")
def priority_prediction(request: PriorityRequest):
    priority, confidence = predict_priority(
        request.category_id,
        request.citizen_severity,
        request.description_length,
    )

    return {
        "priority": priority,
        "confidence": round(float(confidence), 4),
    }


# =========================================================
# DUPLICATE ISSUE DETECTION
# =========================================================

class DuplicateCandidate(BaseModel):
    issue_id: int
    description: str


class DuplicateRequest(BaseModel):
    description: str = Field(min_length=1)
    candidates: list[DuplicateCandidate] = Field(
        default_factory=list
    )


@app.post("/duplicate")
def detect_duplicate(request: DuplicateRequest):
    description = request.description.strip()

    candidates = [
        candidate
        for candidate in request.candidates
        if candidate.description.strip()
    ]

    if not description or not candidates:
        return {
            "is_duplicate": False,
            "candidate_issue_id": None,
            "similarity": 0.0,
        }

    documents = [description] + [
        candidate.description
        for candidate in candidates
    ]

    try:
        vectorizer = TfidfVectorizer(
            lowercase=True,
            strip_accents="unicode",
            ngram_range=(1, 2),
        )

        matrix = vectorizer.fit_transform(documents)

        similarities = cosine_similarity(
            matrix[0:1],
            matrix[1:],
        )[0]

    except ValueError:
        return {
            "is_duplicate": False,
            "candidate_issue_id": None,
            "similarity": 0.0,
        }

    best_index = int(similarities.argmax())
    best_score = float(similarities[best_index])

    return {
        "is_duplicate": best_score >= 0.60,
        "candidate_issue_id": candidates[best_index].issue_id,
        "similarity": round(best_score, 4),
    }


# =========================================================
# GEMINI IMAGE-ANALYSIS PROMPT
# =========================================================

IMAGE_ANALYSIS_PROMPT = """
You are the visual issue-assessment assistant for CivicConnect,
a public civic issue reporting platform.

Analyze the attached image and return one valid JSON object only.
Do not include markdown fences.

Decide whether the photo shows a visible civic or public
infrastructure issue that a local authority could address.

Choose exactly one category from:
ROAD_DAMAGE, GARBAGE, STREETLIGHT, WATER_LEAKAGE,
DRAINAGE, TRAFFIC, OTHER.

Return these fields:

- is_civic_issue:
  Boolean indicating whether a clear civic issue is visible.

- category:
  One of the allowed category codes.

- suggested_title:
  A concise, neutral report title, ideally under 12 words.

- suggested_description:
  A clear 1-3 sentence description suitable for the citizen's
  issue report. Include only details that are supported by
  the image. Do not invent an address or exact location.

- summary:
  A concise explanation of what appears to be wrong.

- visual_evidence:
  Observable details actually visible in the image.

- suggested_severity:
  An integer from 1 to 5 based only on visible scale and danger:
  1 = minor
  2 = low
  3 = moderate
  4 = high
  5 = critical or an apparent immediate hazard

- confidence:
  A number from 0 to 1 reflecting visual confidence.

Be cautious. Do not claim an exact location, cause, ownership,
injury or other unseen fact unless it is clearly supported.

If no civic issue is evident, set is_civic_issue to false,
category to OTHER, severity to 1, and explain uncertainty
in summary.

Severity is an editable recommendation, not a final authority
decision. The citizen must review all suggestions before
submitting a report.
""".strip()


# =========================================================
# NORMALIZE GEMINI RESPONSE
# =========================================================

def _normalise_image_result(result: dict) -> dict:
    category = re.sub(
        r"[\s-]+",
        "_",
        str(result.get("category", "OTHER")).strip().upper(),
    )

    if category not in ALLOWED_CATEGORIES:
        category = "OTHER"

    is_civic_issue = result.get("is_civic_issue", True)

    if isinstance(is_civic_issue, str):
        is_civic_issue = (
            is_civic_issue.strip().lower()
            in {"true", "yes", "1"}
        )
    else:
        is_civic_issue = bool(is_civic_issue)

    summary = str(
        result.get("summary")
        or result.get("suggested_description")
        or ""
    ).strip()

    visual_evidence = str(
        result.get("visual_evidence") or ""
    ).strip()

    suggested_description = str(
        result.get("suggested_description") or ""
    ).strip()

    if not suggested_description:
        description_parts = [
            part
            for part in (
                summary,
                (
                    f"Visible evidence: {visual_evidence}"
                    if visual_evidence
                    else ""
                ),
            )
            if part
        ]

        suggested_description = "\n\n".join(
            description_parts
        )

    if not summary:
        summary = (
            suggested_description
            or "The image could not be described clearly."
        )

    suggested_title = str(
        result.get("suggested_title")
        or result.get("title")
        or ""
    ).strip()

    if not suggested_title:
        suggested_title = re.split(
            r"[.!?\n]",
            summary,
            maxsplit=1,
        )[0].strip()[:160]

    suggested_title = (
        suggested_title[:160]
        or "Civic issue reported from photo"
    )

    raw_severity = result.get(
        "suggested_severity",
        result.get("severity", 3),
    )

    try:
        severity = int(float(raw_severity))
    except (TypeError, ValueError):
        severity = 3

    severity = min(5, max(1, severity))

    if not is_civic_issue:
        severity = 1

    try:
        confidence = float(result.get("confidence", 0.5))
    except (TypeError, ValueError):
        confidence = 0.5

    confidence = min(1.0, max(0.0, confidence))

    # Return both primary and compatibility field names so
    # the frontend can consume the complete suggested draft.
    return {
        "is_civic_issue": is_civic_issue,
        "category": category,
        "suggested_category": category,
        "suggested_title": suggested_title,
        "title": suggested_title,
        "summary": summary,
        "suggested_description": suggested_description,
        "description": suggested_description,
        "visual_evidence": visual_evidence,
        "suggested_severity": severity,
        "severity": severity,
        "confidence": round(confidence, 4),
    }


# =========================================================
# GEMINI IMAGE ANALYSIS
# =========================================================

def analyze_image_with_gemini(
    image_bytes: bytes,
    mime_type: str,
) -> dict:
    if gemini_client is None:
        raise RuntimeError(
            "GEMINI_API_KEY is not configured in ai-service/.env"
        )

    response = gemini_client.models.generate_content(
        model=GEMINI_MODEL,
        contents=[
            IMAGE_ANALYSIS_PROMPT,
            types.Part.from_bytes(
                data=image_bytes,
                mime_type=mime_type,
            ),
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            temperature=0.1,
            max_output_tokens=700,
        ),
    )

    raw_text = (response.text or "").strip()

    if not raw_text:
        raise ValueError(
            "Gemini returned an empty image-analysis response"
        )

    # Defensive handling in case JSON arrives inside code fences.
    if raw_text.startswith("```"):
        raw_text = re.sub(
            r"^```(?:json)?\s*|\s*```$",
            "",
            raw_text,
            flags=re.IGNORECASE,
        ).strip()

    parsed = json.loads(raw_text)

    if not isinstance(parsed, dict):
        raise ValueError(
            "Gemini returned an unexpected response format"
        )

    return _normalise_image_result(parsed)


# =========================================================
# IMAGE-PREDICTION ENDPOINT
# =========================================================

@app.post("/predict-image")
async def predict_image(
    file: Optional[UploadFile] = File(default=None),
    image: Optional[UploadFile] = File(default=None),
    photos: Optional[list[UploadFile]] = File(default=None),
):
    """
    Analyze the first available uploaded photo and return an
    editable AI draft containing title, description, category
    and suggested severity.
    """

    candidates = [file, image]

    if photos:
        candidates.extend(photos)

    upload = next(
        (
            candidate
            for candidate in candidates
            if candidate is not None
        ),
        None,
    )

    if upload is None:
        raise HTTPException(
            status_code=400,
            detail=(
                "Upload one image using the file, image, "
                "or photos field."
            ),
        )

    mime_type = (upload.content_type or "").lower().strip()

    if mime_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Use a JPG, PNG, or WebP image.",
        )

    image_bytes = await upload.read()

    if not image_bytes:
        raise HTTPException(
            status_code=400,
            detail="The uploaded image is empty.",
        )

    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Each image must be 5 MB or smaller.",
        )

    try:
        result = await asyncio.to_thread(
            analyze_image_with_gemini,
            image_bytes,
            mime_type,
        )

        return result

    except Exception as exc:
        logger.exception("Gemini image analysis failed")

        status = getattr(exc, "status_code", None)
        error_text = str(exc).upper()

        if (
            status == 503
            or "503" in error_text
            or "UNAVAILABLE" in error_text
        ):
            raise HTTPException(
                status_code=503,
                detail=(
                    "Gemini is temporarily overloaded. "
                    "Please retry, or complete the report manually."
                ),
            ) from exc

        if "GEMINI_API_KEY" in str(exc):
            raise HTTPException(
                status_code=503,
                detail=(
                    "Gemini is not configured. Check the API key "
                    "in ai-service/.env."
                ),
            ) from exc

        raise HTTPException(
            status_code=502,
            detail=(
                "Image analysis failed. You can still complete "
                "the report manually."
            ),
        ) from exc