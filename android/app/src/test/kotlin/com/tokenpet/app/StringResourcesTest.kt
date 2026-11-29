package com.tokenpet.app

import com.tokenpet.testing.androidSourceRoot
import com.tokenpet.testing.resourceElements
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StringResourcesTest {
    private val parameter = Regex("""%(?:([1-9]\d*)\$)?[-#+0,(]*\d*(?:\.\d+)?(?:[tT][a-zA-Z]|[bBhHsScCdoxXeEfgGaA])""")

    @Test fun bothLanguagesHaveIdenticalKeysAndFormatArguments() {
        val modules = androidSourceRoot().listFiles().orEmpty().filter { File(it, "src/main/res").isDirectory }
        var checked = 0
        for (module in modules) {
            val res = File(module, "src/main/res")
            val en = File(res, "values/strings.xml")
            val zh = File(res, "values-zh/strings.xml")
            if (!en.exists() && !zh.exists()) continue
            assertTrue("${module.name} 缺少语言资源", en.isFile && zh.isFile)
            val english = entries(en)
            val chinese = entries(zh)
            assertEquals(module.name, english.keys, chinese.keys)
            for ((key, args) in english) assertEquals("${module.name}/$key", args, chinese[key])
            checked += english.size
        }
        assertTrue("没有检查到任何字符串资源", checked > 0)
    }

    private fun entries(file: File): Map<String, List<Int>> {
        val result = mutableMapOf<String, List<Int>>()
        for (element in resourceElements(file)) {
            val name = element.getAttribute("name")
            val variants = if (element.tagName == "plurals") {
                val items = element.getElementsByTagName("item")
                (0 until items.length).map { items.item(it).textContent }
            } else listOf(element.textContent)
            val arguments = variants.map { value ->
                assertTrue("$file/$name 值为空", value.trim().removeSurrounding("\"").isNotBlank())
                parameter.findAll(value.replace("%%", "")).mapIndexed { index, match ->
                    match.groupValues[1].toIntOrNull() ?: index + 1
                }.sorted().toList()
            }
            check(arguments.isNotEmpty()) { "$file/$name 缺少复数形式" }
            arguments.forEach { assertEquals("$file/$name", arguments.first(), it) }
            assertTrue("$file/$name 重复", result.put("${element.tagName}/$name", arguments.first()) == null)
        }
        return result
    }
}
