import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from ai_explanations_api import router as ai_explanations_router
from auth_api import router as auth_router
from comments_api import router as comments_router
from db import ensure_ai_explanations_table, ensure_library_table, ensure_progress_table
from library_api import router as library_router
from progress_api import router as progress_router

app = FastAPI(title="Clinical Project API")

DEFAULT_ALLOWED_ORIGINS = [
    "https://quiz.mol6021023.site",
    "https://api.mol6021023.site",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]

allowed_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", ",".join(DEFAULT_ALLOWED_ORIGINS)).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def startup_event():
    ensure_progress_table()
    ensure_library_table()
    ensure_ai_explanations_table()


@app.get("/")
def read_root():
    return {"message": "FastAPI is running successfully!"}


app.include_router(comments_router)
app.include_router(auth_router)
app.include_router(progress_router)
app.include_router(library_router)
app.include_router(ai_explanations_router)
