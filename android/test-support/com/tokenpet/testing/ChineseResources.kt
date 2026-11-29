package com.tokenpet.testing

import com.tokenpet.core.AppLanguage
import java.io.File
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.rules.ExternalResource
import org.w3c.dom.Element

fun androidSourceRoot(): File = generateSequence(File("").absoluteFile) { it.parentFile }
    .first { File(it, "settings.gradle.kts").isFile && File(it, "feature-main").isDirectory }

fun resourceElements(file: File): List<Element> {
    val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).documentElement.childNodes
    return (0 until nodes.length).mapNotNull { nodes.item(it) as? Element }
}

class ChineseResources(private val module: String) : ExternalResource() {
    private lateinit var previous: Locale
    private val resolver = AppLanguage::class.java.getDeclaredField("testStrings").apply { isAccessible = true }

    override fun before() {
        val strings = mutableMapOf<Int, String>()
        for (name in listOf("core", module).distinct()) {
            val folder = File(androidSourceRoot(), name)
            val namespace = Regex("""namespace = "([^"]+)"""").find(File(folder, "build.gradle.kts").readText())!!.groupValues[1]
            val resources = File(folder, "src/main/res/values-zh/strings.xml")
            for (element in resourceElements(resources)) {
                val type = if (element.tagName == "plurals") "plurals" else "string"
                val resourceClass = Class.forName("$namespace.R\$$type")
                val id = resourceClass.getField(element.getAttribute("name")).getInt(null)
                val raw = if (type == "string") element.textContent else
                    (element.getElementsByTagName("item").item(0) as Element).textContent
                strings[id] = raw.removeSurrounding("\"").replace(Regex("""\\(.)""")) {
                    when (it.groupValues[1]) {
                        "n" -> "\n"
                        "t" -> "\t"
                        else -> it.groupValues[1]
                    }
                }
            }
        }
        previous = Locale.getDefault()
        Locale.setDefault(Locale.SIMPLIFIED_CHINESE)
        val read: (Int, Int?) -> String = { id, _ -> strings.getValue(id) }
        resolver.set(AppLanguage, read)
    }

    override fun after() {
        resolver.set(AppLanguage, null)
        Locale.setDefault(previous)
    }
}
