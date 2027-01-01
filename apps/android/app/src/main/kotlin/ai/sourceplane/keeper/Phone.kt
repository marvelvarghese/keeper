package ai.sourceplane.keeper

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Who is signed in on this phone, in which workspace. */
class Session(val token: String, val user: String, val org: String, val slug: String?, val account: Account)

/**
 * The part of the phone that is Keeper's: the session, and a folder for each
 * person and workspace (`Kept`). The phone's own backups leave it out
 * (`allowBackup` in the manifest), and signing out empties it.
 */
class Phone(context: Context) {
    private val root = File(context.filesDir, "keeper")
    private val file = File(root, "session")

    /** The session is only readable with a key that the phone's Keystore never gives out. */
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
            )
        }.generateKey()
    }

    var session: Session?
        get() {
            if (!file.exists()) return null
            return try {
                val bytes = file.readBytes()
                val words = Cipher.getInstance(CIPHER).run {
                    init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
                    doFinal(bytes, 12, bytes.size - 12)
                }
                val all = JSONObject(String(words))
                Session(all.getString("token"), all.getString("user"), all.getString("org"), all.text("slug"), Account(all.getString("workspace"), all.text("displayName"), all.text("email")))
            } catch (_: GeneralSecurityException) {
                // The phone's keys were reset: the person signs in again, and what they wrote is still here.
                null
            } catch (_: org.json.JSONException) {
                null
            } catch (_: IndexOutOfBoundsException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        }
        set(now) {
            if (now == null) {
                file.delete()
                return
            }
            // One person's pages at a time.
            for (other in root.listFiles().orEmpty()) if (other.isDirectory && other.name != folder(now.user)) other.deleteRecursively()
            val words = JSONObject().put("token", now.token).put("user", now.user).put("org", now.org).put("slug", now.slug ?: JSONObject.NULL)
                .put("workspace", now.account.workspace).put("displayName", now.account.displayName ?: JSONObject.NULL).put("email", now.account.email ?: JSONObject.NULL)
            val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
            root.mkdirs()
            file.writeBytes(cipher.iv + cipher.doFinal(words.toString().toByteArray()))
        }

    fun home(session: Session) = root.resolve(folder(session.user)).resolve(folder(session.org))

    fun wipe() {
        root.deleteRecursively()
    }

    /** Ids come from the server: only what a folder's name may hold. */
    private fun folder(id: String) = id.filter { it.isLetterOrDigit() || it == '_' }

    private companion object {
        const val KEY = "keeper-session"
        const val CIPHER = "AES/GCM/NoPadding"
    }
}
