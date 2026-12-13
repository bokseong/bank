package kr.hsbokseong.bank_collector

// Match the deposit markers from collector-android. A balance or an unrelated
// number elsewhere in the same notification is not a transfer amount.
object DepositParser {
    private const val number = """([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)"""
    private val after = Regex("""(?:입금|받음)\s*[:：]?\s*$number\s*원""")
    private val before = Regex("""(?<![0-9,.\-])$number\s*원\s*(?:입금|받음)""")
    private val sender = Regex("""(?:입금자|보낸 분|보낸사람)\s*[:：]?\s*([가-힣A-Za-z0-9*]{2,40})""")
    private val balance = Regex("""(?:잔액|잔고)\s*[:：]?\s*$""")
    private val cancelled = Regex("""(?:입금|받음)\s*(?:취소|예정|요청|실패)|(?:취소|예정)\s*입금""")

    fun amount(text: String): Long? {
        if (cancelled.containsMatchIn(text)) return null
        var found: Long? = null
        for (pattern in listOf(after, before)) {
            for (match in pattern.findAll(text)) {
                if (pattern === before && balance.containsMatchIn(text.substring(0, match.range.first))) continue
                val value = match.groupValues[1].replace(",", "").toLongOrNull() ?: return null
                if (value !in 1L..20_000L || (found != null && value != found)) return null
                found = value
            }
        }
        return found
    }

    fun sender(text: String) = sender.find(text)?.groupValues?.get(1).orEmpty()
}
