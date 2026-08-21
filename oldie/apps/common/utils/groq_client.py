import os
import logging
from groq import Groq

logger = logging.getLogger(__name__)

def get_groq_client():
    """Instantiate a Groq client using the API key from the environment.
    The key is expected to be set in the `.env` file and loaded into os.environ.
    """
    api_key = os.getenv("GROQ_API_KEY")
    if not api_key:
        logger.error("GROQ_API_KEY not found in environment")
        raise RuntimeError("GROQ_API_KEY is required for Groq operations")
    return Groq(api_key=api_key)
