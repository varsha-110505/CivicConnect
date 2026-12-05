def predict_priority(
    category_id: int,
    citizen_severity: int,
    description_length: int
):
    """
    Prototype priority estimator.

    Returns a priority label and a confidence score.
    Priority is based on citizen-reported severity and
    description length.
    """

    severity = max(1, min(5, int(citizen_severity)))
    length = max(0, int(description_length))

    if severity >= 4:
        priority = "HIGH"
        confidence = 0.90

    elif severity == 3:
        if length >= 300:
            priority = "HIGH"
            confidence = 0.78
        else:
            priority = "MEDIUM"
            confidence = 0.85

    elif severity == 2:
        if length >= 500:
            priority = "MEDIUM"
            confidence = 0.72
        else:
            priority = "LOW"
            confidence = 0.82

    else:
        priority = "LOW"
        confidence = 0.90

    return priority, confidence