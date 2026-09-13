<div align="center">
  <img src="./public/inkstead-whatsapp-logo.png" alt="Inkstead AI Logo" width="160" style="border-radius: 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.2);" />
  <h1>Inkstead AI</h1>
  <p><strong>The Conversational Personal Shopping Assistant on WhatsApp</strong></p>
  <p><em>Transforming conversational shopping queries into curated product recommendations, real-time pricing, and one-tap purchase cards.</em></p>

  <p>
    <a href="https://hono.dev"><img src="https://img.shields.io/badge/Framework-Hono-E36002?style=for-the-badge&logo=hono&logoColor=white" alt="Hono" /></a>
    <a href="https://workers.cloudflare.com"><img src="https://img.shields.io/badge/Runtime-Cloudflare%20Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" /></a>
    <a href="https://developers.facebook.com/docs/whatsapp"><img src="https://img.shields.io/badge/Messaging-WhatsApp%20Cloud%20API-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="WhatsApp Cloud API" /></a>
    <a href="https://typescriptlang.org"><img src="https://img.shields.io/badge/Language-TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  </p>
</div>

---

## Overview

Inkstead AI is an intelligent personal shopping assistant built for WhatsApp. Rather than scrolling through dozens of retail tabs, filtering confusing search results, and manually comparing prices, users simply text Inkstead in natural, conversational language.

Inkstead searches live e-commerce inventories, filters top options tailored to user constraints and preferred retailers, and returns rich WhatsApp Call-to-Action (CTA) cards with live pricing in Nigerian Naira (₦ / NGN), crisp product imagery, and direct merchant purchase links.

<div align="center">
  <img src="./public/inkstead-product-mockup.png" alt="Inkstead AI WhatsApp Product Mockup" width="380" style="border-radius: 36px; margin: 24px 0; box-shadow: 0 12px 32px rgba(0,0,0,0.15);" />
</div>

---

## Core Features

- **Conversational WhatsApp Interface**: Native integration with Meta WhatsApp Cloud API (`v25.0`), featuring interactive button menus, typing indicators, and rich Call-to-Action (CTA) URL cards.
- **Dual-LLM Intelligence (Qwen & Gemini)**:
  - Powered by Alibaba DashScope Qwen (`qwen3.7-plus`) and Google Gemini for high-precision natural language understanding and autonomous tool execution.
  - Multi-round agentic function calling (`search_live_products`, `get_user_profile`, `update_user_profile`, `get_conversation_history`).
- **Live Product Grounding**: Real-time Google Shopping integration via the Serper API targeting Nigerian merchants (`gl=ng`) with fallback grounding, ensuring real items, active stock, and transparent pricing.
- **Guided 3-Step Onboarding State Machine**: Automatically guides first-time shoppers through personalized setup (Name -> Preferred Stores -> Shopping Categories) before unlocking product recommendations.
- **Edge-First Serverless Architecture**: Built on Hono running on Cloudflare Workers with Cloudflare Queues (`whatsapp-webhook-queue`) for non-blocking asynchronous webhook ingestion that eliminates Meta 15-second webhook timeout drops.
- **High-Performance WASM Image Pipeline**: Uses `@cf-wasm/photon` (Rust-compiled WebAssembly) to convert, resize, and proxy live store thumbnails into WhatsApp-compliant JPEG images on the edge (`/whatsapp/image-proxy`).
- **Dual Persistence Engine**:
  - **Production**: Cloudflare KV (`INKSTEAD_KV`) for zero-latency serverless state.
  - **Local Development**: SQLite (`data/inkstead.sqlite`) via `better-sqlite3`.

---

## System Architecture

```mermaid
flowchart LR
    U["WhatsApp User<br/>Text / Button Tap"]
    --> M["Meta Cloud API<br/>v25.0 Graph API"]
    --> W["Cloudflare Worker<br/>Hono Serverless"]
    --> Q["Cloudflare Queue<br/>Async Decoupling"]
    --> AI["AI Agent Engine<br/>Qwen 3.7 / Gemini"]
    --> S["Google Shopping<br/>Serper (gl=ng)"]
    --> CTA["WhatsApp CTA Cards<br/>Interactive Store Links"]

    style U fill:#0284c7,stroke:#38bdf8,stroke-width:2px,color:#ffffff
    style M fill:#16a34a,stroke:#4ade80,stroke-width:2px,color:#ffffff
    style W fill:#ea580c,stroke:#fb923c,stroke-width:2px,color:#ffffff
    style Q fill:#d97706,stroke:#facc15,stroke-width:2px,color:#ffffff
    style AI fill:#9333ea,stroke:#c084fc,stroke-width:2px,color:#ffffff
    style S fill:#0891b2,stroke:#22d3ee,stroke-width:2px,color:#ffffff
    style CTA fill:#16a34a,stroke:#4ade80,stroke-width:2px,color:#ffffff
```

```mermaid
sequenceDiagram
    autonumber

    box rgb(8, 47, 73) User & Messaging
    actor User as WhatsApp User
    participant Meta as Meta Cloud API
    end

    box rgb(67, 20, 7) Cloudflare Edge
    participant Worker as Cloudflare Worker (Hono)
    participant Queue as Cloudflare Queue
    end

    box rgb(59, 7, 100) AI & Grounding
    participant Agent as AI Engine (Qwen / Gemini)
    participant Serper as Google Shopping (Serper)
    end

    box rgb(20, 83, 45) Storage
    participant Storage as Cloudflare KV / SQLite
    end

    User->>Meta: "Search iPhone 16 under ₦2,000,000"
    Meta->>Worker: POST /whatsapp/webhook
    Worker-->>Meta: 200 OK (Fast ACK)
    Worker->>Queue: Enqueue Webhook Event

    critical Async Processing & Live Grounding
        Queue->>Worker: Consume Queued Event
        Worker->>Storage: Load Profile & History
        Storage-->>Worker: Account Preferences
        Worker->>Agent: Run Agentic Reasoning Loop
        Agent->>Serper: Query Google Shopping (gl=ng)
        Serper-->>Agent: Live Listings, Prices (₦), & Images
        Agent-->>Worker: Match Findings & Recommendations
        Worker->>Storage: Save Turn & Updated Profile
        Worker->>Meta: Send Interactive CTA Cards
        Meta->>User: Deliver WhatsApp Product Cards
    end
```

---

## User Onboarding State Machine

Inkstead ensures each shopper receives tailored recommendations by guiding new numbers through a structured onboarding flow:

```mermaid
flowchart LR
    S1["<strong>Step 1</strong><br/>Capture Name<br/><code>AWAITING_NAME</code>"]
    --> S2["<strong>Step 2</strong><br/>Store Preference<br/><code>AWAITING_STORE</code>"]
    --> S3["<strong>Step 3</strong><br/>Category Preference<br/><code>AWAITING_CATEGORY</code>"]
    --> S4["<strong>Step 4</strong><br/>Active Shopper<br/><code>ACTIVE</code>"]

    style S1 fill:#0284c7,stroke:#38bdf8,stroke-width:2px,color:#ffffff
    style S2 fill:#4f46e5,stroke:#818cf8,stroke-width:2px,color:#ffffff
    style S3 fill:#9333ea,stroke:#c084fc,stroke-width:2px,color:#ffffff
    style S4 fill:#16a34a,stroke:#4ade80,stroke-width:2px,color:#ffffff
```

| State | Prompt Sent to User | UI Component | Next State |
|---|---|---|---|
| `AWAITING_NAME` | *"Welcome to Inkstead AI! What preferred name should I call you?"* | Text Input | `AWAITING_STORE` |
| `AWAITING_STORE` | *"Which online stores do you prefer to shop from?"* | Interactive Quick Reply Buttons (`Jumia`, `Konga`, `All Stores`) | `AWAITING_CATEGORY` |
| `AWAITING_CATEGORY` | *"What item categories are you most interested in?"* | Interactive Quick Reply Buttons (`Phones & Tech`, `Fashion & Shoes`, `Skip`) | `ACTIVE` |
| `ACTIVE` | Shopping assistant ready for open product searches & comparisons | Interactive CTA URL Cards & Buttons | Ready |

---

## Environment Configuration

Create a `.env` file in the root directory modeled after `.env.example`:

```bash
cp .env.example .env
```

### Environment Variables Reference

| Variable | Required | Description | Example |
|---|:---:|---|---|
| `WHATSAPP_TOKEN` | **Yes** | Meta WhatsApp Cloud API System User Access Token | `EAAx...` |
| `WHATSAPP_PHONE_NUMBER_ID` | **Yes** | Phone Number ID from WhatsApp App Dashboard | `109283746501928` |
| `WHATSAPP_VERIFY_TOKEN` | **Yes** | Custom webhook secret token for Meta handshake verification | `inkstead_verify_secret` |
| `WHATSAPP_API_VERSION` | No | Graph API version (default: `v25.0`) | `v25.0` |
| `APP_PUBLIC_URL` | **Yes** | Public HTTPS base URL used for image proxying | `https://inksteadai.aguowisdom.workers.dev` |
| `QWEN_API_KEY` | **Yes** | Alibaba DashScope API Key for Qwen 3.7 | `sk-dashscope-...` |
| `GEMINI_API_KEY` | Optional | Google Gemini API Key | `AIzaSy...` |
| `GEMINI_MODEL` | Optional | Gemini model identifier (default: `gemini-3.5-flash-lite`) | `gemini-3.5-flash-lite` |
| `SERPER_API_KEY` | **Yes** | Serper Google Shopping Search API Key | `serper_key_...` |
| `PORT` | No | Local development HTTP port (default: `3000`) | `3000` |

---

## Quickstart & Local Development

### 1. Prerequisites
- **Node.js**: `v20.x` or higher
- **Package Manager**: `npm`
- **Tunneling Tool**: [ngrok](https://ngrok.com/) (to expose your local port to Meta's webhook)
- **Meta for Developers Account**: An active WhatsApp Business app

### 2. Install Dependencies
```bash
npm install
```

### 3. Start Local Development Server
```bash
npm run dev
```
The server starts at `http://localhost:3000` using `tsx watch src/index.ts` with local SQLite storage at `data/inkstead.sqlite`.

### 4. Expose Local Webhook with ngrok
```bash
ngrok http 3000
```
Copy the secure URL generated (e.g., `https://abc123.ngrok-free.app`).

### 5. Configure Meta WhatsApp Cloud API Webhook
1. Go to the [Meta Developer Dashboard](https://developers.facebook.com/).
2. Select your WhatsApp App -> **WhatsApp** -> **Configuration**.
3. In **Webhook**, click **Edit**:
   - **Callback URL**: `https://<your-ngrok-domain>/whatsapp/webhook`
   - **Verify Token**: The exact value set in your `WHATSAPP_VERIFY_TOKEN`.
4. Click **Verify and Save**.
5. Under **Webhook fields**, click **Manage** and subscribe to **`messages`**.

---

## Cloudflare Workers Deployment

Inkstead is configured for instant deployment via Cloudflare Workers and Cloudflare Queues:

### 1. Authenticate Wrangler CLI
```bash
npx wrangler login
```

### 2. Provision Cloudflare KV & Queues
Ensure the KV namespace and Queues match `wrangler.jsonc`:
```bash
# Create KV Namespace
npx wrangler kv namespace create INKSTEAD_KV

# Create WhatsApp Queue
npx wrangler queues create whatsapp-webhook-queue
```

### 3. Deploy to the Edge
```bash
npm run deploy
```

Set your production secrets via Wrangler:
```bash
npx wrangler secret put WHATSAPP_TOKEN
npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID
npx wrangler secret put WHATSAPP_VERIFY_TOKEN
npx wrangler secret put QWEN_API_KEY
npx wrangler secret put SERPER_API_KEY
npx wrangler secret put APP_PUBLIC_URL
```

---

## API Endpoints

### 1. Webhook Verification
- **Endpoint**: `GET /whatsapp/webhook`
- **Description**: Handles Meta's initial handshake verification using `hub.mode`, `hub.verify_token`, and `hub.challenge`.

### 2. Webhook Event Ingestion
- **Endpoint**: `POST /whatsapp/webhook`
- **Description**: Receives real-time WhatsApp incoming messages and button interactions, offloading them to `WHATSAPP_QUEUE` for resilient processing.

### 3. Image Conversion Proxy
- **Endpoint**: `GET /whatsapp/image-proxy?url=<encoded_image_url>`
- **Description**: Downloads external e-commerce product thumbnails, transforms them via WebAssembly (`@cf-wasm/photon`), and streams optimized JPEG bytes compatible with WhatsApp CTA media headers.

### 4. Test Account Reset Utility
- **Endpoint**: `GET /whatsapp/reset-user?phone=<phone_number>`
- **Description**: Administrative helper to wipe a specific phone number's onboarding status and history from KV / SQLite for clean testing.
- **Example**:
  ```bash
  curl "http://localhost:3000/whatsapp/reset-user?phone=2348012345678"
  ```

---

## Project Structure

```
inksteadai/
├── public/
│   ├── inkstead-product-mockup.png # Phone interface product demonstration
│   └── inkstead-whatsapp-logo.png   # Project brand asset
├── data/
│   └── inkstead.sqlite             # Local SQLite database (development)
├── src/
│   ├── index.ts                    # Hono application & Cloudflare Worker entrypoint
│   ├── common/
│   │   └── config.ts               # Environment configuration helper (Worker env & dotenv)
│   ├── qwen/
│   │   └── qwen.service.ts         # Qwen 3.7 & Gemini LLM agent, tools, & intent parsing
│   ├── serper/
│   │   └── serper.service.ts       # Google Shopping product search & filtering
│   ├── user/
│   │   ├── interfaces/
│   │   │   └── user-account.interface.ts # Account and chat history type definitions
│   │   └── user.service.ts         # Dual persistence layer (SQLite + Cloudflare KV)
│   └── whatsapp/
│       ├── dto/
│       │   └── send-message.dto.ts # Validation DTOs
│       ├── interfaces/
│       │   └── whatsapp.interface.ts     # Meta Cloud API webhook payload types
│       └── whatsapp.service.ts     # Meta API client, CTA cards, interactive buttons, & WASM proxy
├── package.json                    # Project dependencies & scripts
├── tsconfig.json                   # TypeScript configuration
└── wrangler.jsonc                  # Cloudflare Workers, KV, & Queue bindings
```

---

## Roadmap

- [x] **Phase 1: WhatsApp Shopping Assistant MVP**
  - [x] Cloudflare Workers + Hono serverless core
  - [x] DashScope Qwen 3.7 & Gemini conversational reasoning
  - [x] Live Google Shopping search via Serper (Nigeria targeted)
  - [x] 3-step onboarding flow with interactive button selection
  - [x] Interactive CTA URL cards with WebAssembly image optimization
  - [x] Cloudflare Queues asynchronous message decoupling
- [ ] **Phase 2: Checkout & Order Delegation**
  - [ ] "Buy for me" automated checkout delegation
  - [ ] Cart summary & payment checkout via Paystack / Flutterwave
- [ ] **Phase 3: Smart Monitoring & Alerts**
  - [ ] Automated price drop and back-in-stock alerts
  - [ ] Saved wishlist & gift registry management
- [ ] **Phase 4: Multi-Channel & Regional Scale**
  - [ ] Expansion to additional African and emerging markets
  - [ ] Multi-currency support (USD, KES, GHS, ZAR)

---

## License

This project is licensed under the [MIT License](LICENSE).
