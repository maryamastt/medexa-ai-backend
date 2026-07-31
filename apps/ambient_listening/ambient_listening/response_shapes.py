"""Helpers for shaping filtered list API responses."""


def enveloped_list(*, filter_field, filter_value, resource_name, items, strip_fields=()):
    """
    Hoist a single parent filter into an envelope and strip that redundant
    field from each item.

    {
      "<filter_field>": "<filter_value>",
      "<resource_name>": [ { ...item without strip_fields... }, ... ]
    }
    """
    cleaned = []
    for item in items:
        row = dict(item)
        for field in strip_fields:
            row.pop(field, None)
        cleaned.append(row)
    return {
        filter_field: filter_value,
        resource_name: cleaned,
    }
