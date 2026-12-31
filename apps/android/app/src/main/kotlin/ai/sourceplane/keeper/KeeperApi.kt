package ai.sourceplane.keeper

import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** What the server said when it said no. */
class ApiError(val status: Int, val code: String, message: String) : Exception(message)

data class PageRow(val id: String, val title: String, val icon: String?)

class LoadedDoc(val state: ByteArray, val schemaVersion: Int)

/** The few calls the trial makes, on Keeper's test copy. */
class KeeperApi(private val edge: String = "https://keeper-api-edge-stage.cookpool.workers.dev") {
    var token: String? = null

    /** Sends a code to `email`; answers the challenge it belongs to. */
    suspend fun startLogin(email: String): String = call("POST", "/v1/auth/login/start", JSONObject().put("email", email)).getString("challengeId")

    suspend fun completeLogin(challenge: String, code: String) {
        token = call("POST", "/v1/auth/login/complete", JSONObject().put("challengeId", challenge).put("code", code)).getString("token")
    }

    /** The first workspace the person is in. */
    suspend fun workspace(): String? {
        val all = call("GET", "/v1/organizations").getJSONArray("organizations")
        return if (all.length() == 0) null else all.getJSONObject(0).getString("id")
    }

    suspend fun pages(org: String): List<PageRow> {
        val all = call("GET", "/v1/organizations/$org/pages?all=1&sort=edited").getJSONArray("pages")
        return List(all.length()) { all.getJSONObject(it) }
            .filter { it.getString("kind") != "database" }
            .map { PageRow(it.getString("id"), it.getString("title").ifBlank { "Untitled" }, it.optString("icon").takeIf { icon -> icon.isNotEmpty() && icon != "null" }) }
    }

    suspend fun doc(org: String, page: String): LoadedDoc {
        val doc = call("GET", "/v1/organizations/$org/pages/$page/doc")
        return LoadedDoc(doc.getString("state").decoded(), doc.getInt("schemaVersion"))
    }

    /** Sends a change; answers what the server has that this phone lacks. */
    suspend fun save(org: String, page: String, update: ByteArray, stateVector: ByteArray, schemaVersion: Int): ByteArray =
        call("POST", "/v1/organizations/$org/pages/$page/doc", JSONObject().put("update", update.encoded()).put("stateVector", stateVector.encoded()).put("schemaVersion", schemaVersion))
            .getString("update").decoded()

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
            answer.getJSONObject("data")
        } finally {
            connection.disconnect()
        }
    }
}

private fun String.decoded(): ByteArray = java.util.Base64.getDecoder().decode(this)
private fun ByteArray.encoded(): String = java.util.Base64.getEncoder().encodeToString(this)
