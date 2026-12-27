# CodeAlpha E-Commerce Platform — REST API Specification

## 1. API Design Principles & Response Envelopes

### Success Envelope
```json
{
  "success": true,
  "message": "Operation completed",
  "data": {},
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

### Paginated Collection Envelope
```json
{
  "success": true,
  "data": [],
  "pagination": {
    "page": 1,
    "limit": 20,
    "totalItems": 142,
    "totalPages": 8
  },
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

### Standardized Error Envelope
```json
{
  "success": false,
  "message": "A safe, human-readable error description",
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

---

## 2. Operational & Health Endpoints

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Liveness probe confirming the Node.js HTTP process is active (`200 OK`). |
| `GET` | `/api/ready` | Public | Readiness probe verifying active PostgreSQL database pool connectivity (`200 OK` or `503 Service Unavailable`). |

---

---

Business endpoints (catalog, cart, wishlist, checkout, orders, reviews, coupons, admin) are documented in [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) and [`ADMIN_API.md`](ADMIN_API.md). The API is mounted under `/api` (there is no `/api/v1` prefix).
