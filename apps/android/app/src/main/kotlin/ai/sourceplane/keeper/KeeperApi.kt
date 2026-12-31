package ai.sourceplane.keeper

import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.Instant
import keeper.document.PageDoc
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** What the server said when it said no. */
class ApiError(val status: Int, val code: String, message: String) : Exception(message)

class LoadedDoc(val state: ByteArray, val schemaVersion: Int)

/** The few calls the app makes, on Keeper's test copy. */
class KeeperApi(private val edge: String = "https://keeper-api-edge-stage.cookpool.workers.dev") : Source {
    private var token: String? = null
    private var org = ""
    override var account = Account("", null, null)
        private set

    /** Sends a code to `email`; answers the challenge it belongs to. */
    suspend fun startLogin(email: String): String = call("POST", "/v1/auth/login/start", JSONObject().put("email", email)).getString("challengeId")

    /** Signs in, to the first workspace the person is in; false when there is none. */
    suspend fun completeLogin(challenge: String, code: String): Boolean {
        token = call("POST", "/v1/auth/login/complete", JSONObject().put("challengeId", challenge).put("code", code)).getString("token")
        val user = call("GET", "/v1/auth/session").getJSONObject("user")
        val first = call("GET", "/v1/organizations").getJSONArray("organizations").rows { it }.firstOrNull() ?: return false
        org = "/v1/organizations/${first.getString("id")}"
        account = Account(first.getString("name"), user.text("displayName"), user.text("email"))
        return true
    }

    override suspend fun library() = call("GET", "$org/pages?all=1&sort=edited&limit=100").getJSONArray("pages").rows(::page)
    override suspend fun favorites() = call("GET", "$org/favorites").getJSONArray("favorites").rows { page(it.getJSONObject("page")) }

    override suspend fun meetings() = call("GET", "$org/meetings").getJSONArray("meetings").rows {
        MeetingRow(it.getString("id"), it.getString("pageId"), titled(it.text("title")), it.getString("state"), Instant.parse(it.text("startedAt") ?: it.getString("createdAt")), it.text("notesAt") != null)
    }

    override suspend fun inbox() = call("GET", "$org/inbox?filter=all").getJSONArray("items").rows {
        InboxRow(it.getString("id"), it.getString("pageId"), titled(it.text("pageTitle")), it.getString("kind"), it.optString("snippet"), Instant.parse(it.getString("createdAt")), it.text("readAt") == null)
    }

    override suspend fun search(words: String) = call("GET", "$org/search?q=${URLEncoder.encode(words, "UTF-8")}").getJSONArray("results").rows {
        // The matched words come between two control characters.
        Hit(page(it.getJSONObject("page")), it.optString("snippet").filter { letter -> letter >= ' ' })
    }

    override suspend fun create(title: String, words: String): PageRow {
        val body = JSONObject().put("title", title)
        if (words.isNotEmpty()) body.put("content", JSONObject().put("markdown", words))
        return page(call("POST", "$org/pages", body).getJSONObject("page"))
    }

    override suspend fun favorite(page: String, on: Boolean) {
        call(if (on) "PUT" else "DELETE", "$org/favorites/$page")
    }

    override suspend fun trash(page: String) {
        call("DELETE", "$org/pages/$page")
    }

    override suspend fun restore(page: String) {
        call("POST", "$org/pages/$page/restore")
    }

    override suspend fun open(page: PageRow): EditorModel {
        val doc = call("GET", "$org/pages/${page.id}/doc")
        return EditorModel(PageDoc.open(doc.getString("state").decoded(), doc.getInt("schemaVersion").toUInt()), Home(this, page.id))
    }

    /** Sends a change; answers what the server has that this phone lacks. */
    suspend fun save(page: String, update: ByteArray, stateVector: ByteArray, schemaVersion: Int): ByteArray =
        call("POST", "$org/pages/$page/doc", JSONObject().put("update", update.encoded()).put("stateVector", stateVector.encoded()).put("schemaVersion", schemaVersion))
            .getString("update").decoded()

    private fun titled(title: String?) = title?.ifBlank { null } ?: "Untitled"

    private fun page(from: JSONObject): PageRow {
        val root = from.optJSONObject("root")
        return PageRow(
            from.getString("id"), titled(from.text("title")), from.text("icon"), Instant.parse(from.getString("updatedAt")),
            root?.takeIf { it.getString("id") != from.getString("id") }?.let { titled(it.text("title")) }, from.optString("kind", "page"),
        )
    }

    private suspend fun call(method: String, path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        val connection = URL(edge + path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("accept", "application/json")
            token?.let { connection.setRequestProperty("authorization", "Bearer $it") }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("content-type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.readText().orEmpty()
            val answer = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
            if (status >= 400) {
                val error = answer.optJSONObject("error")
                throw ApiError(status, error?.optString("code").orEmpty(), error?.optString("message").orEmpty())
            }
            answer.optJSONObject("data") ?: JSONObject()
        } finally {
            connection.disconnect()
        }
    }
}

private fun String.decoded(): ByteArray = java.util.Base64.getDecoder().decode(this)
private fun ByteArray.encoded(): String = java.util.Base64.getEncoder().encodeToString(this)
private fun <T> JSONArray.rows(read: (JSONObject) -> T): List<T> = List(length()) { read(getJSONObject(it)) }

/** A string, or null where the server says null or says nothing. */
private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name)
