import kr.hsbokseong.bank_collector.DepositParser

// JVM regression checks without an account, network connection or Android device.
fun main() {
    val samples = listOf(
        "입금 1원" to 1L, "받음： 30 원" to 30L, "1,000원 입금" to 1000L,
        "19,970 원 받음" to 19970L, "입금: 20,000원 잔액 23,000원" to 20000L,
        "입금 1,000원 입금 1,000원" to 1000L, "입금 5원 잔액 10,000원 입금자 테스트" to 5L,
        "입금 0원" to null, "입금 20,001원" to null, "거래후 잔액 2,000원" to null,
        "입금 안내 잔액 3000원" to null, "출금 1,000원" to null, "입금 취소 1원" to null,
        "1원 입금취소" to null, "입금 1,00원" to null, "1,23원 받음" to null,
        "받음 2,000원 입금 3,000원" to null, "-3,000원 입금" to null
    )
    for ((text, expected) in samples) check(DepositParser.amount(text) == expected) { text }
    check(DepositParser.sender("입금자: 테스트") == "테스트")
    check(DepositParser.sender("보낸 분 이*수") == "이*수")
    check(DepositParser.sender("입금 1원") == "")
    println("PASS ${samples.size} amounts and 3 sender labels")
}
