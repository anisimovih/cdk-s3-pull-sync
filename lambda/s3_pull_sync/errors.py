MAX_ERROR_CHARS = 500


def truncate_error(message: str) -> str:
    """Bound per-key error strings so worker outputs and alerts stay small."""
    return message[:MAX_ERROR_CHARS]
