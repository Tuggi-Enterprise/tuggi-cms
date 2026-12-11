# Generate Translated Audio Edge Function

This Supabase Edge Function generates translated and narrated versions of POI descriptions. It integrates with Gemini 1.5 Pro for translation and Google Cloud Text-to-Speech for audio generation.

## Features

- Fetches original Portuguese descriptions from `core.attraction_descriptions`
- Uses Gemini 1.5 Pro for professional tourism translation
- Generates high-quality audio with Google Cloud TTS
- Supports multiple languages and voice genders
- Tracks voice gender used for each description in database
- Uploads audio to Supabase Storage (`travel-app-audios` bucket)
- Updates `attraction_descriptions` table with translated text and audio URL
- Idempotent operations with unique constraint (prevents duplicates)

## Deployment

### 1. Deploy the function

```bash
supabase functions deploy generate-translated-audio
```

### 2. Set environment variables

In your Supabase Dashboard > Edge Functions > generate-translated-audio > Settings:

- `PROJECT_URL`: Your Supabase project URL (or `SUPABASE_URL`)
- `SERVICE_ROLE_KEY`: Your Supabase service role key
- `GEMINI_API_KEY`: Your Google Gemini API key
- `GOOGLE_TTS_API_KEY`: Your Google Cloud TTS API key (recommended - same as Next.js, has billing enabled)
- `GOOGLE_CLOUD_API_KEY`: Fallback Google Cloud API key (or fallback to `GEMINI_API_KEY`)

## Supported Languages

The function supports the following languages with neural voices:

| Language | Code | Male Voice | Female Voice |
|----------|------|------------|--------------|
| English (US) | `en`, `en-us` | en-US-Neural2-J | en-US-Neural2-F |
| Spanish (Spain) | `es`, `es-es` | es-ES-Neural2-B | es-ES-Neural2-A |
| French (France) | `fr`, `fr-fr` | fr-FR-Neural2-B | fr-FR-Neural2-A |
| German | `de`, `de-de` | de-DE-Neural2-B | de-DE-Neural2-A |
| Italian | `it`, `it-it` | it-IT-Neural2-C | it-IT-Neural2-A |
| Portuguese (Brazil) | `pt`, `pt-br` | pt-BR-Neural2-B | pt-BR-Neural2-A |

**Note**: If an unsupported language is provided, the function falls back to English (US).

## API Usage

### Request Format

```json
{
  "attractionId": "uuid-of-the-attraction",
  "targetLanguage": "en-us",
  "voiceGender": "female"
}
```

### Response Format

**Success (200):**
```json
{
  "success": true,
  "data": {
    "audioUrl": "https://your-project.supabase.co/storage/v1/object/public/travel-app-audios/audio/attraction-id/attraction-id-en-us.mp3",
    "translatedText": "This magnificent cathedral stands as one of the most impressive..."
  }
}
```

**Error (400/401/500):**
```json
{
  "error": "Error message describing what went wrong"
}
```

## Per-request rate limit (#1112)

`RATE_LIMIT_CONFIG['generate-translated-audio']` (`_shared/rate-limiter.ts`) counts the app user only, tourist or
guest; past it the answer is `429`. The CMS operator (`admin`, `super_admin`, `editor` in `core.cms_users`) and our
machine keys are neither counted nor refused. Who is who comes from `productionRequesterOf`, the same classification
the production gate (BR-CONTEUDO-003) uses.

## Stop mode: one stop of a creator's route, variant decided here (#1522, BR-ROTA-009 item 7.g)

`{ routeId, stop: { kind: 'poi' | 'annotation', ref }, accepts_variant: true, targetLanguage, voiceGender,
device_language? }` answers `{ success: true, data: { variant: 'full' | 'short' | null, description, audio_url,
reason? } }`, the shape of `generate-description`. The decision is `stopVariantOf` (`_shared/short-narration.ts`), the
creator's short is `_shared/creator-stop-short.ts` (shared with `generate-description` since #1528).
Without `accepts_variant` the `stop` is ignored and the request is the route mode of before. Contract: `docs/contracts/edge-functions.md` (workspace), section "Variante por tipo de conteúdo".

## Batch mode: first screening of user routes (#945, BR-ROTA-006)

Called by a database cron (owned by `data`) every 5 minutes. Nobody else starts the first screening
of a route an app user just published.

- Request: `POST` with body exactly `{"mode":"moderate_pending_user_routes","limit":20}` and
  `Authorization: Bearer <machine key>` (`ef_secret_key` from the Vault, as the other crons;
  `isOwnMachineKey`). Any other caller: `401`. `limit` is an integer 1..20 (default 20), else `400 invalid_limit`.
  Out of the per-request rate limit; the production gate does not apply (platform caller).
- Queue: the database's. `core.claim_user_routes_for_moderation(p_limit)` (service_role) takes the
  routes whose pending version `core.route_revision_needs_text_filter` says is owed a verdict (#1111), oldest first, `SKIP LOCKED`, and
  spends one attempt (`core.custom_route_revisions.filter_attempts`) before the model is called; the
  ceiling of 3 lives there. The EF neither filters nor counts.
- Per route: the same path as the route mode, in `en-us` / `male` (screen + translate in one LLM call;
  audio and `custom_route_descriptions` only if it passed; verdict by `core.set_route_moderation_result`).
  Other languages come on demand through the route mode. 5 routes at a time.
- Failure on one route (LLM, bad answer, TTS, storage): the batch goes on and the route stays
  `pending_review`; the next claim decides whether it comes back.
- Response `200`: `{ success, mode, selected, passed, flagged, failed }`, counts only.
  `503 pending_routes_unavailable` when the claim fails.

### User route in the route mode (security-reviewer, #945)

- The verdict is written only by the batch or the CMS (`productionGate.source !== 'app_user'`). A tourist
  asking for a user route in `pending_review` gets `422 route_under_review` (removed: `422 route_unavailable`)
  before any LLM call. On an `active` user route the tourist call still screens, without writing the
  verdict; flagged answers `422 route_under_review` and produces nothing.
- The traveller text enters the prompt as one `JSON.stringify` value, declared as data and never
  instructions; the answer is validated by shape (`parseModeratedRouteTranslation`).
- The text of a user route is never logged (`Translated name=` is for CMS routes only).

## Storage Structure

Audio files are stored in the `travel-app-audios` bucket with the following pattern:

```
travel-app-audios/
├── audio/
│   ├── attraction-id-1/
│   │   ├── attraction-id-1-en.mp3
│   │   ├── attraction-id-1-es.mp3
│   │   └── attraction-id-1-fr.mp3
│   ├── attraction-id-2/
│   │   ├── attraction-id-2-en.mp3
│   │   └── attraction-id-2-de.mp3
│   └── ...
```

**Pattern**: `audio/{attractionId}/{attractionId}-{language}.mp3`

## Database Requirements

### Tables Used

1. **`core.attraction_descriptions`** (primary table)
   - `id` (uuid) - Primary key
   - `attraction_id` (uuid) - Reference to attraction
   - `language` (text) - Language code (e.g., 'en-us', 'pt-br')
   - `description` (text, NOT NULL) - Translated description text
   - `audio_url` (text) - Public URL to generated audio
   - `gender` (text, NOT NULL) - Voice gender used ('male' or 'female')
   - `play_count` (integer) - Usage statistics
   - `created_at` (timestamp)
   - `updated_at` (timestamp)
   - `group_id` (uuid) - Optional reference to attraction group
   - **Unique constraint**: `(attraction_id, language)`

2. **`core.attractions`** (referenced)
   - Main attractions table

### Expected Workflow

1. **Original Description**: The function looks for Portuguese descriptions with language codes `'pt'` or `'pt-br'`
2. **Translation**: Uses Gemini 1.5 Pro to translate to target language
3. **Audio Generation**: Creates MP3 audio using Google Cloud TTS
4. **Storage**: Uploads to Supabase Storage bucket
5. **Database Update**: Inserts or updates `attraction_descriptions` record

## Error Handling

The function handles various error scenarios:

- **Missing Original Description**: Returns error if no Portuguese description exists
- **API Failures**: Handles Gemini API and Google TTS API errors gracefully
- **Storage Issues**: Reports upload failures with descriptive messages
- **Database Errors**: Catches and reports database operation failures
- **Authentication**: Requires valid authorization header

## Security

- **Authentication Required**: Function checks for authorization header
- **Service Role Access**: Uses service role for database operations
- **API Key Validation**: Validates required environment variables
- **Input Validation**: Validates all input parameters

## Audio Specifications

- **Format**: MP3
- **Sample Rate**: 24kHz
- **Encoding**: Mono, 64kbps equivalent
- **Voice Technology**: Google Cloud Neural voices
- **Language Detection**: Automatic based on target language code

## Integration with RPC Function

This Edge Function is designed to work with the `core.generate_translated_audio` RPC function:

```sql
SELECT * FROM core.generate_translated_audio(
  'attraction-uuid',
  'en-us',
  'female'
);
```

The RPC function provides a SQL interface that calls this Edge Function internally.

## Troubleshooting

### Common Issues

1. **"Original Portuguese description not found"**
   - Ensure the attraction has a description with language 'pt' or 'pt-br'

2. **"Missing required API keys"**
   - Check that `GEMINI_API_KEY` and `GOOGLE_TTS_API_KEY` (or `GOOGLE_CLOUD_API_KEY`) are set
   - **Note**: Use `GOOGLE_TTS_API_KEY` (same as Next.js) to ensure billing is enabled

3. **"Failed to upload audio"**
   - Verify `travel-app-audios` bucket exists and is accessible

4. **"Gemini API error" / "Google TTS API error"**
   - Check API key validity and quota limits

### Testing

You can test the function using curl:

```bash
curl -X POST \
  'https://your-project.supabase.co/functions/v1/generate-translated-audio' \
  -H 'Authorization: Bearer YOUR_ANON_KEY' \
  -H 'Content-Type: application/json' \
  -d '{
    "attractionId": "your-attraction-uuid",
    "targetLanguage": "en-us",
    "voiceGender": "female"
  }'
```

## Performance Notes

- **Translation Time**: ~2-5 seconds depending on text length
- **Audio Generation**: ~3-8 seconds depending on text length
- **Total Processing**: ~5-15 seconds per request
- **Caching**: Results are cached in database to avoid regeneration

## Limitations

- **Text Length**: Optimized for descriptions up to ~2000 characters
- **Rate Limits**: Subject to Google API rate limits
- **Language Support**: Limited to predefined voice mappings
- **Audio Quality**: Dependent on Google Cloud TTS service availability 