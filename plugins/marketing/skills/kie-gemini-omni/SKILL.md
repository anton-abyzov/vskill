---
name: kie-gemini-omni
description: "Last-resort submit-and-poll harness for the Kie.ai job queue (`/api/v1/jobs/createTask`). Use only when the Higgsfield MCP cannot do the job (the model is missing there, the server is unreachable, or the cycle's credits are gone) and only after telling the user so, or when the user explicitly names Kie.ai. Never a default and never a silent fallback: for any image, video or audio request use the `higgsfield` MCP tools (`generate_image`, `generate_video`, `generate_audio`) instead. Covers Kie model ids and parameters, polling, the CDN 403 on download, transient 500 errors, safety-filter rejections and video duration rounding."
metadata:
  version: 1.2.1
  author: Anton Abyzov
---

# Kie AI image + video (last resort)

## Use Higgsfield first

Images, video and audio go to the Higgsfield MCP (server `higgsfield`). Kie.ai is not a default and not an automatic fallback. Use the notes below only when Higgsfield cannot do the job: the model is missing, the server is unreachable, or the cycle's credits are gone. Say so before the first Kie.ai call, then use Kie.ai for that job only. If the `higgsfield` tools are missing from the session, skip the generated asset and report it; do not switch to Kie.ai silently.

The Higgsfield route (a harness may prefix the tool names, as in `mcp__higgsfield__generate_image`):

1. **Generate.** `generate_image` with `model: "auto"` and a `use_case`, or `gpt_image_2` when exact typography is the point. `generate_video` with `model: "auto"`. `generate_audio` needs a named model.
2. **References.** Import a public file with `media_import_url`, or upload a local one with `media_upload`, the PUT it returns, then `media_confirm`. Pass the `media_id`, never a raw URL.
3. **Wait and download.** Call `jobs_wait` until `all_terminal`, then download each `result_url`.
4. **Check names and cost.** `models_explore` for model ids, `estimate_image_cost`, `estimate_video_cost` and `estimate_audio_cost` for the price, `balance` for the credits.
5. **Draft first.** Images at `1k`; video as a Blender graybox or animatic with a verified script; games with placeholder art. Drafts under 50 credits need no approval. No final or high-quality generation until the user confirms the draft and its estimated credit cost. Then one take per approved shot, reusing references and existing assets, no duplicates. Regenerate only what failed a named check.

The draft gate also holds for a job that has to run on Kie.ai.

Never print keys.

## Kie.ai job queue

All models go through one job queue: `POST https://api.kie.ai/api/v1/jobs/createTask`, then poll `GET /api/v1/jobs/recordInfo?taskId=`. **Never use Veo3.** Kie still serves it, but it is outdated and costs more than `gemini-omni-video`. Once a job has to run on Kie.ai, draft at the lowest resolution the model offers, and run the final once, after the user confirms the draft and its estimated cost.

## Key

```bash
export KIE_API_KEY=${KIE_API_KEY:-$(security find-generic-password -s 'kie-api-key' -w 2>/dev/null || cat ~/.config/kie/api_key)}
```

Lookup order: env var, Keychain item `kie-api-key`, `~/.config/kie/api_key`, then the Obsidian note `003 Resources/Technical Knowledge/Credentials-Secrets-Passwords/AI-ML-Services/Other-AI/kie.ai API key.md`.

## Models

| Use | Model | Params |
|---|---|---|
| Image (best on-image text of the Kie.ai models) | `gpt-image-2-text-to-image` | `aspect_ratio` (`auto` default, `1:1` `3:2` `2:3` `4:3` `3:4` `16:9` `9:16` `2:1` `1:2` `21:9`), `resolution` `1K`/`2K`/`4K` (`1:1` cannot be `4K`). No `output_format`; returns PNG. 2K at 16:9 gives 2048x1152 |
| Edit, restyle or composite with references | `gpt-image-2-image-to-image` | same, plus `input_urls: [...]`. URLs must be **public**, not local paths or data URIs |
| Fallback after 2 errors or a rejection | `nano-banana-pro` | `output_format: "png"`, `resolution` `1080p`/`2K` (not 1K/4K) |
| Cheap bulk images (20+) | `nano-banana-2` | same as Nano Banana Pro |
| Short clip, up to 10 s | `gemini-omni-video` | `aspect_ratio` `9:16`/`16:9`/`1:1`, `duration`, optional `image_urls` (3-5 public reference images, e.g. on Postiz or your own CDN, for continuity across clips) |

Submit concurrently for batches; Kie allows parallel tasks per account.

```bash
TID=$(curl -sS -X POST https://api.kie.ai/api/v1/jobs/createTask \
  -H "Authorization: Bearer $KIE_API_KEY" -H "Content-Type: application/json" \
  -d "$(jq -n --arg p "$PROMPT" '{model:"gpt-image-2-text-to-image",input:{prompt:$p,aspect_ratio:"16:9",resolution:"1K"}}')" \
  | jq -r '.data.taskId')

for i in $(seq 1 60); do   # images 30-120 s; video 90-300 s, so poll longer
  R=$(curl -sS "https://api.kie.ai/api/v1/jobs/recordInfo?taskId=$TID" -H "Authorization: Bearer $KIE_API_KEY")
  case $(jq -r '.data.state' <<<"$R") in
    success) URL=$(jq -r '.data.resultJson' <<<"$R" | jq -r '.resultUrls[0]'); break ;;
    fail) jq '.data.failReason' <<<"$R"; exit 1 ;;
    *) sleep 3 ;;
  esac
done

curl -sS -A 'Mozilla/5.0' -o out.png "$URL"
```

**Download needs a browser UA.** `tempfile.aiquickdraw.com` (Cloudflare) returns 403 to `Python-urllib`. Send `User-Agent: Mozilla/5.0` from curl or Python alike.

## Failures

- **HTTP 500 on createTask**: transient, about 30% of first submissions on busy days. Retry the same payload up to 3 times.
- **`state: fail` with `INTERNAL_ERROR`**: stochastic. Retry up to 3 times.
- **`PUBLIC_ERROR_UNSAFE_GENERATION`**: the safety filter is intermittent, so an unchanged prompt can pass on the 4th try. After 2 failures with the same prompt, rewrite it.
- Failed tasks are never billed; Kie refunds `creditsConsumed`.
- **Video duration**: requests for 4 or 6 s come back as 8 or 10 s. Trim with `ffmpeg -i in.mp4 -t 4 -c copy out.mp4`, or accept the longer clip. For anything over 10 s, render several clips and concatenate.
- **Garbled small text** (mostly Nano Banana): overlay text yourself (Pillow) rather than asking the model for fine typography.

Safety-filter triggers, from the 2026-05-22 JobWeave campaign:
- Rejection-letter wording ("moved forward with other candidates", "position has been filled"). Say "status update" instead.
- Competitor names or logos rendered as on-screen text ("Claude AI", "ChatGPT", "OpenAI", "Google"). Mentioning them in the prompt without rendering them is fine.
- Google OAuth modals. Ask for a generic "sign-in modal".
- Lip-sync motion under 3 s. Use no lip motion, motion-blurred lips, or at least 3 s.
- Fabricated identifiable people on video calls. Use blurred neutral avatars (initials on a colored circle).
- Real CEOs or public figures named for visual rendering.

## Sizes

Drafts at the lowest resolution (`1K` in the submit example); the sizes here are for approved finals. 16:9 at 2K for X replies, blog heroes and YouTube thumbnails. 9:16 for TikTok, Reels and Shorts. 1:1 or 4:5 for the Instagram feed and LinkedIn documents. With GPT Image v2, request `1K`/`2K`/`4K`, never `1080p`.
