/**
 * Find My on the fixture Mac (docs/archive/implementation/macos/findmy.md §5): four made-up people around a made-up town,
 * Wilgendam, one of them without a place; a read that takes a couple of seconds (reading, then ready), and a map drawn for
 * the fixtures in both themes with each located person's spot on it.
 * The names, places and coordinates are invented (the town's middle is open water). Not imported by production code.
 */
import {
  findMySeen,
  HOST_FIND_MY_AGAIN_MS,
  type HostFindMy,
  type HostFindMyCode,
  type HostFindMyMap,
  HostFindMyMapQuery,
  type HostFindMyPerson,
} from '@whombat/core/domain';
import type { HostsFixtureAnswer } from './fixtures';

/** A drawn town (streets, parks, a river), 1200 × 640, light. Made for the fixtures: no real map. */
export const FIND_MY_MAP_LIGHT_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAABLAAAAKACAMAAAC7VXFqAAAAHlBMVEXz8Oqp0+/P5sP////746HmyYPr5t07gvb////P4PgqGrB3AAAnhElEQVR42u3d6ZqjKhSF4QTb3P8ln+dUV3U5gAIy7OHjb69Kmw28QaLmtYhsr7uWkyEdbev656etKzURn87oL0816YAJA1F2+ncGAJYqsJLd5QssBgtgUUHAAizSgEUasACLNGABFmAxWACLCkpL53xH4g+sz23b/gekVad3YFET4eltb1ETwHIJ1vUcoIKABVik5aQBC7AAizRgkQYswCINWIAFWIAFWIAlPr3tK8ACLMCiJmrAoiaA5R6slZoAFmCRFp0uWmJRQcACLNKARRqwAIs0YBlK727MoSaABVjURAdYiZ5yCNaS/yekbaTLwaKCc9J5YHmqCYMFsKgJYAEWaQ1gZYhFBQELsEhPTZcssajgvPT9JwtgMVgAiwqKAyvVT4DFYAEsKghYgEUasEgDFmCRBizAAiyGFmBRQcACLNICwMoXiwpOS2dcfgJYDBYPacDSBVaylwCLwgAWFQQswCINWKQBC7BIAxZgARZDC7Co4Mx0zi2fgEVhvIG1UhPpYKX7SP27LGwMFqfp/CUWFXQK1iKxMVgAC7AUgrU4bQwWwAKs1ulGk3PbR3YFYg+LNGBdpbVM5XUuWGy6kwas+/RCu11g8S0hUxmwcl4bRW6XJe36MquLnIKV20hLTdd/fFveINnvlSjr+S1YzAbAGpVWd8Ix6YsfRhVgAdZlmh2Se7D48AEswLpPsxtScZ5TVO+C6QAqM9K7k3Zq8gAsnHiwbSKm+wFLDVj3HeQLLDTx2P2ABViANe4rHQY5YAEWYLX6fpiBKB+sIrGoIGBp3cMibSINWKLTJXvugEVhAIsKCgEro3sAi8IAFhUELMAiDVikAeshWNwW7C+de/szFZySzuwedxVksADWypQQ3DuAdXpiSP6fkDaULvoMp4Jj02XrX08VZLAAFmABFmCRBizSgAVYpAELsACLwQJYVBCwAIs0YJEuS2f/MjdgURh/YF2KRQUng0VNAIt0/rWJVBCwAIs0YJEGLMAiDViABVgMLcCigsPSuTfmABaFASwqKAisvN/lBiwKA1hUELAAi7QksHLmBRUELMAiLSENWIAFWKQBi/SjdP6eO2BRGMCigmLAuvMKsCgMYFFBwAIs0oBFGrAAi3QTsFZqAliARVp0OmdmUEHAAizSgEU6kc5+GBZgURjAooKSwKImgEUasAALsEgDFmnAAizSgAVYZmtS1hgsgHUzN6jg4HTBjTldj2SR2BgsvtMZH+ZUcBpYF14tThuDBbAAq3E6PJuT2z6xzg97WKQB6ybdYeKFq6YULDbdSQPWfVrZGiHktpZg8S0hUxmw1rzBQivH6h9aOb2zlnxJ6BWs7EZaaJr9ktvd2qb1DrXt9pW3XcL4PqeZ+J3ToqfxKkAsfT0fnjXAAqyqNCc190ssPnwaa3VrFmDdpIv+ZFQaSarOc8rrnT89RI6T0enQrjUFy1PvFCNHe7RtIusDqwQs90us0La1BctH77zQxPfkBKzsdGjfLr0CLD1g0UWAJSwd+rRGCyzAevwFMYNcHVgrNUmlQ78GWL33sEhbSmdPEMcVDH0bYAEWacBqlg5hoFiA5Qms9HAALMCqS4cRLeIVYNkFq9VdEYBFTY7pEIaKtbuQF7BSYGXffigtXTE0FL7LnunbW20d1mTzaKtx7efW5y1Y7up9m1Z88A1GB5MTsC7TIYwWC7BMgtXwIw2wbp4g7hisEIaLBVj2wGq+DPc9Oe+WWH7BCmG4WCtg2QKr294BYAHWIR3Gt/0CC7C0g9V1uxOwAGubDjMaYNkBa8BXNIDFlPhJB8ACrPr0oC1PwGJK/E0HwAKs6vSwPU/AYkp8pQNgAVZteuB48QnWtVgeayLBK8DSCdbgIeNwNQFYDe6f6LHAAix9YE0YNIAFWIAFWDXpScMGsHyDFQALsCrS88ZNACzHYAXAAqyKdAhTxQIswJrnFWBpAyvMbj7BWpkSQhZYL8DSBFaY3/wMluslFmABFmBdp4OMBlgOp0QALMAqTIegQyzAAizAAqwQlIgFWIDVbc8dsJSAFWQ1wPI1JaQssAJg6QArBD1iARZgAZZvsEJQJJY9sGJiARZgAZa8r5QrxDIzWC6XWK6mRBADVgAs+WCFoEoswAIswHIMVgi6xAIswOr1MCzAkg9WCMrEAizA6rbAAqwUWK+iP+mXDkGbWP1rMiidBZb6d6kMLBf1Xkrb9x8VHU6fdAjqxOpek1HpXLB0v0t9YM2tySKxARZg3TzWHbAkgrU4bWIGSwj6xLIzlQFLkld/wQo++CnsSymDJQSFYgGWyppczSA5C6zpXsnsSyGHE4JGsQCrw3HPnaU6wPJ6wg5YgFUGlvkmCCwvBFWB9cpvPdJBRxtak8L0s3l6+PEDq7u1okdiDKzZo0peWsThhKBcrMt3qWE2H35xeMoXPyKmxEyvAAuwGje7p0LJJZazKSFngQVYYsEKAbFanefU9s7u4byOpwRgWQTLzkZnX7AUDRbAmi3W6YwQsKJguf5iptUulv7BAliABViABViABVjTwWp6OCHoFwuw7KSF3JjzAiyhm+6AJQustFiANXSBBViABVjJdMYSC7AAC7BCMCAWYBlKiwDrBViABViABVg2wJp3a6M6sIzeeJq+/dnSu8xKC9hzd1VvVU9rCEGxWIAFWP0WWIAFWIAFWBnp6WC9AAuwAOsGrJRY/sD6TAbrBViABVg3acACLMACLMDSmB7vVeRLWsACLMACrKz0xAXWC7AAC7AAqywNWIAFWIClJw1YgAVYSsBaAWvs0AQswAKswnRqieV2AgEWYAEWYOlJT/EKsAALsACrKj0DrA9gARZgAVZVGrAAC7AAS08asAALsABLURqwxIH1KvqTtmkbYM2sYLP07pFMH6vvsjw90qsdWE7rfZ0GLMC6WWIxgYYusKh3DlhL0X/QMG0GrGkVbJfOAMvAu6xJTwPLab0Fg2XjEcmAZT3ddUABFmABFmC1TXccToAFWIAFWK3TvQbT4dsO6i0arI9erwDL2wTqM5YOdafegAVYeWBFxWIC9RmtqQ8K6g1YgJWVBqxhmxifdNmpt2ywPmq9AiyvE6jlIAIswAIswOqdbqUVYKkD66PVK8ByPoGKh0/0tY+PenVV76W0ARZgAdaDdD5Wqdc+Vl3Mu1wkNhHdr9Qr02CtgFWQvh41169dB9bitAEWYN0ssQCrNB2KpuC26B750beH9Xnp9AqwdL5LYZNWKlhsugMWYN2nvS0ydjfmZFvCt4RKvySe6ZVHsGjZlGT2zqnmnFTngPXKb13SCrwaXpOitOmzk2a7tdPGdzod/UlCMfNSXFrM4aj26vJdqjw9GQmW78kJWIDVpTndT2ECARZgKRRLy3nOs965mD1MoC7pFbAGgNWl2fNK32ABrPFgpStOBWXvsGjdwDI0WAALsABLv1gvwGICAZZesHodjlavAAuCAMvZprtcsV6AxQQCLMCKpXV6ZQisK7GYQM3TuwtJqInCg1fplcUJBFjUG7Ay0hq9YgJBEPUeCpagGyFl3/Bs/MbTyO3PBt8l9eZpDcOe3yiGKyYQE4h6A5agR5AygZhAfdOHX6mnJkrB+qjwyjpYKxNoHFi/DyCjggrBEkCW08FynkJMIMASBtar7E/GpGd/OyixJgPSV2B5rUm/9DVYVFATWFPJ8jtYAAuwNIC1FP0Ho9Izr72SWpPO6RuwXNakW3q9BYsKqgJrClm+BwtgDQXr8kc/qKA+sD6zvAIswAIswKpIT7oTxz1Y55+dYgIBFmDlpIddeMVgufqdPCYQYAFWXnrQdaIMFsACLMBqkR5yWTuDBbDGpWM35lBBK2D1NIvBAlhTwdp4RQXtgNXHLCYQYAEWYHVL97zBmcECWIAFWK3T3R7HwGA5X31NTQALsJ6nuzw7hsFynkbUpFM6vudOBY2C9ar+kR26H7BkgbX1igpaBqvwAaV0P2ABFmBJSd/ccEP3AxZgARZpwKKCgAVYpKeDtVKTbunEnjsVBCzSRenDJz816Q3WzisqCFikAQuwAIs0YFFBwAIs0oAFWC5qspQ2hhZpwAKsWFskNoYWacCakY78xnbJay9OG0OLdBqsL7GoSXE6Z+ZtwVpc88MeFuln6f0Sy9y7lDFXxYPFpjtpwLpPe1lcPAGLbwmZyqTzwKLlUlKwh8UYLAfrld9IC0y7Olup360V05e7jULGd2GjMN3S67Y5OFt58sWPp3GyrTFzB7Cy0r2m+21TBBbjBLAA6z6tbP803f5sW3O3+vTOmppNTCDA0gmW95ZNVLwd/kLcYAEswBKc9nzJbHYZHxL1xC3AspfO2nOngmrAyj/6soVkSboHUXVw9XyXRWCNPxKr6awFFhVsApbdwowjqswtwAIsKkhhroUaQVQmXIAFWFTQZ2FkEtVgZ74bWCsTCLAEgmV2v06PUI3gYtddQTobLCpo/62KIqrZ/57tFmDJT+d9SUgFr/6k4PZDcWm5RLU/pMNr9an3BViax4mYdPLOZyqYdfOzvoNXQ9TuuBseaHrBBViABVjzD14hUal32XHBBViAZTF9/GQWefBqiKoftr0WXIAFWOrTybkm5+AlEbXer6Ia1aT7DtcTsP40P90knfyVeip4O/tnH7wyorrWZNiCK+vTDbBGgBUZWO5qUjT/xx+8GqJmdWj/BRdgAdbkdLUAIw5e0SpKUvcP+UoRsABrVLqJAWP9FH+iJ7D7+36lCFiA1TXdWoFWB696L0rJIB/5lSJgdUyvxsHq6UCzCSSXKFtTYtBXioDVFawLr5S+y1EUlBy8ylWU1SnRecGVeKw7BAHWeKTywTJwomd8SnRccAEWYJ3TkzhIXjiq7ESPKfGd7rDgAizAqrhQqvP8l/VEu6xFFFMie2g96opDp1BvV2BJQmq3Ea2BKAZ5xfdQD3v1BNbP5bTU+2n68sacmcctDKn4cUu7i5hB3jD9YOBtwSq5vZreKQArWkYZz5Kbj9RnGli3qygGeed0xWDcrbAKruGi3grAEraUKnqXEk70GORj0kXD87TEyruGi3oLBUvsplThuxxAFMNWWDpryN6AlXKLegsCS+6m1Gc8WJerKIatgvT1KM4D6/L2auodS9/suTe+hUvoptQQsApO9GBC1Sd+bGSXgRUfItR7zApL3Olexwq2vugAJrSmk8O9YuDnjhXAqn5tcSupQRUsu+iAiW8/3QKsXLcAq+y1J13gnbVmGQVW5iqKqewsvdtq6fVYCC4cvX9tyUhNqCCLd9J3YvV7LAS35sTT8q5BkPMEeCYn6Vuwuj/4FLAEfr0ns4JMTtIZYP1+Kd/rOVw+wZJ8DcKAmiyljclJugis+GOIej341GK9d/WSe6HU57NIbExO0jVgJc5j+rqlt94tLxlpc/Oe1vZd9E9RF5H2kI6BlUqPWXCpqeDX1Lo43esJliqkaurN5CSdQugk1qfspwgau9XoXXacgJl7Uq3B6oKU1BHL5CSdvcT6VN0q8qft1ry0Vr5xvtvEGrYnZWTEMjlJZ4P1bCobcuvh13uVS6ybe1B8jNh/I/GV30iLS3eZlL8TpeXsnrTgelzvhtcglICV80QpV7OBid83rfYLmWZg9V9wdevLThdK3YFVgBRg+UkvtFywWvZO/4vmn42TAVdzxjaxKpECLBFpuKg/zWnVO7sLsjv0/MgF191xj77k/OZid85OWv4JTjzfNVExWOK77q2PZMiCK3Ykc++LOR0yZz7o82wP1v1gGQPWkAXXvyOZo9TFf3h9zgdYOsCii/yB9Z3uuOCScYvx97v8kyUWI/Y5WJQRsAYcSacF1/Rftfp+l5lLLEYshSGtAqwOO1wTf3oPsACLtAewhMJVfw0CYAEW6d5g/dn81ODU457p1sUtxuXvMnMTixFLYUhnp8/LACnHPQquzF9ar3iXeUssxmC8fW6fQkbaYfo0qaQddxe3Cn9DqvJdJn+JgjGY97QGCkNaHVjNnsNV+LAWwAIs0oD1NF3oVup0b8hxJ3+dkDEIWKR9gJUBV2olNf64U0ssxiBgkfYF1nf65kL3yUwAFmCRbr5S2Yul813mPEEYsACLtPq0DbBkplObWFQQsEgDlrx0YolFBQGLNGABFmCRBiwqCFiARRqwPIG1E4sKAhbpBmCt1KRxOr7EooKARbo2fVhiURPAAizSgAVY1ASwSAOWDrC2YlFBwCINWBLT0SUWFQQs0oAFWIBFGrCoIGABFml5YH2JRU06gbURiwrmgPUp+g9Iu0nvl1jUpG06tsSigoBFGrAAC7BIAxYVBCzAIg1YzsD6FYsKAhZpwJKZjiyxqGAmWEvRf0DaR/oMFjVpmM4AiwoCFukCsLZiURPAAizSktOANQasf2JRQcAiDVhC0+cllquaLKWNoUUasAAr1haJjaFFGrAUgrU4bQwt0oDVOl0wAXebWE75YQ+LdB+wVhPvUtac3dZX1IGx6U5aZXp/0tL9SLwtMmrA4ltCJifpHLAWWjYlmfU+bWIxBjPA+vp+8ZXfSEtLOzxnqdyvFdaXhyeOMb55q5PTHs9Z6iDxOU6OP1bL3OGtJtKcweRosp9QTCDAAqxzGikenOW07R3AAizdYOFEg00TPYNlv8nCBOoHVkwsKog+2VuwDBZWWAPSl0ssKqgCLLoIsACLCjYBizICFhUELD17WKQ9pQ9bLNSkI1gRsaggg4V0HVgrYPVJXy2xqCCDhXQtWNQEsACLNGABFmAVNW6yJM3zsGal9w92pyY8rYF0dXq/I0xNuqR3T2ygJoBFugFY/C4hYAEWacAiDViARRqwFIJ12HangoBFuiR9mErUpE869T0hFQQs0nVgfc0kagJYQsD6FP0HpJ2kT2BRkx7pNFhUELBIA5ZYsPZiUUHAIg1Y8tKJJRYVBCzSBenjJz81ASzAIq0ArL/ziJoAlhywlqL/gLSDdBQsKtg+ndjEooKARRqwBKbjSywqCFik89Onz31qAliARVo+WN+ziJoAFmCRBizAim5iUUHAIg1YEtPRJRYVBCzSgAVYgEXaXvp8mkJNAAuwSIsH62cOUZMBYG3EooKARRqwRKZjSywqCFikAQuwAIu0uXTkJIUKAhZgkZYO1r8ZRAVHgEW9AYs0YFFvwCLNBKKC1BuwSAs4RWECAVbn9FLaGCyk2VPhS45YWyQ2BgtpvrVSeBnJ4rQxWEgDVut05WTcVtwTP+xhkQasdFrs9JUFFpvupLm37T69+G27kl9bwreETGXStwus10K7W5Y86R0e55ML1t+x+MpvpIWljZ+ftNywlduXsQ8JxjcTf2xa/flJb7AYJ4AFWDlpzmAy91P48BkN1m/RqaCKg0eMJyc5DXpn+2EPWKPSkSUWFXz8JzjRYs9E+GBJ/HY6Ewiw5qbRhAkEWIAFWLa/zwEsKtgVrH9lp4JPwaKMDtLJPXcq2DV9/pygJgwW0gVgHbyigoAlA6xX2Z+QNp1Og0UFe6ajm1hUkMFCGrBkg7VZYlFBBgvpy3R6C4sK9k3Hzgmp4Kn9fepGwc2KpE2nUwssKtg7va88NUk/reHmhmnSntLXYFHBfukYWFQQsEgDlnCw/i89NQEs0oAlOb0rPTUBLNL36eSeOxUErMnpN4OFdBqsdaUmgCUKrPf7zWAhDVjiwPq/+NQkBtb7/aYwpAFLRHpXfGqSAOv9flMY0rEPeWoCWCLB+rvOojCk91OGmgCWVLAuzGJoARYVHAvWX7GoySVYKbMYWoBFBYekD0ssanIHVhQthhZgUUHAkgrWySyGlpv04ZyEmgCWCrD2ZjG0HIL1NWGoyTSwvjqAmmzS72uwNmYxtACLCo5J7zuAmnynvzy6BevHLIYWYFFBwJqU/odRDlhfaDG0vKSPX6tTE8Camt5BlAvW1x2HDC1fYP29cJGazAPr/y7wXZOTQu+ixtACLCrYPb3rAr81iQr0Lm0MLcCigoDVOZ3k513RGFqG0ytgAdbU9PV66V3ZGFpmwfoDWGLA+rOurmpyf4L3ftAYWqbB+usVNZmQ3naCl5pk7ki9nzUGImBRQcB6mC7YQn8/bwxEwKKCgFV5s03hd37vNo2BaCR92sKiJlPB+hLL6LusgaYVWNwqbQ6sb6+oyYz0foll7l3WI9MSrA1aDETAIq0crKVHewpMa7C+0WIgAhbpnmAt6lobXHqAxZ2HetPnLSxqUp5+PruPV2Jpbm1deXdsDHLFYK1mwVIxyw/fE05oo66sEgTW3/8BJpSCNedIaPdgCR9VXTl5D2mfosKQnpa+AQtIbpcljXpnB5aOUTVEkkFgHfe1btqyvAoa6XaUzD8T6dWU9fxuE0v0cb+HtsH/XaZaplDReSIyECw+fK7FEgnWe1Kb9x8LKDpnMPcLLFa0gPWbfk9vr8n/fdfzG/vt6gyxaNguBbOk8rVJF6V3nx1Tj+Qtqck4Gm+ciJ1AgCUQrLIlVqsjectsso5LkCYuJ1DeJAGVIenKc8JnR/KW3oQeIcN2MlhXc4QKmgPrraa9lkX28THIAQuweh3JW11TdNwMcsDyCVaRWFmv/VbbdL4FBjlg2U/XLbGuX/utvel/MwzyZunMz3QqqBCst5F2eKt23gxT4glYlzOECmoC622rfb+rz+/N2Dbe19UNnEvR7Z6O0pE7n6ngvHTk2WRFr/222Oy/VaYEYClNx/sj57XfZluyjBbfKlPiMp34RAcVTWC9jberMhp9y0yJW7B28wNUlID1dtDuymj5vTMlAEsLWGmx/FiVvbtjvApMIMCSms5YYjmx6ngFwE0ZHRSECQRY2sByYtV7X8HcMrpz3NsESp2AgIpEsPxgdaxgQRm9FMk7WPvZASoCwNr2ydsXVg/A8oTWd7kAC1Qmpk994s+qp2C5MsvVRRCAJRwsp1g9B+vlaVmavALC2gRKfocOKjLAcjzRGoDV65eoVRXTKFiHDV5QkQCWebGya/Ks6G/PagEWqPRNv10sscpq8rzobtECLFDpl/4aa9bBqqhgm6K/PaplaQKtgCUo/W+Y2QWruoLtiu4OrbcpsP4Aloj0boRZ3MR6WMHGRfeKlh2wjhdVg8q49Hl4WVpitalghy7yuNQCLNLP0vGRZQOslhXs1UUed7UAi3RVOj2qdIPVo4L9v+lw1NROoItHL4FK3/T1iNK5idWzgv27yP0FpqrAOj0XAFT6pTOGk6Yl1pAKjuoi92oBFumKH4pQANbYCo7tUMdoARbpn3TBKBIL1qwK/v7Jp+g/eJJ2idbEet+mr54eLvm4NaYLR5CsTSwBFZzYob7Q0gHWClgd0zXDR8ASS1S9d3+yFP0HjdJO1BJT7xuw5h6J3XTtyJkGltB6yzkcB5eXApbP9JNRMxissRVcSpvI7rePFmC5ST8eMWM2sfKOeJnehHe/VbSE1fvyFzshqDrdZrh0XWLtNKj5G8D6+HgUhEywIr9/B0HF6aXpZYddwDpC8PgFHvCjdQ9ryI6AqAZYM9K9FwGtR0lbsFoesPNN95q0zYvifYOlufUYII02sRL1bjZ6Aas0bUqtkRW83MLapRfaSKoaLbE6f701A6x/w/GV3wSn1V/2UF6TJ3NtOyHMgtJxDPYeF/VgjTrs8XPeFlia6ZowlyeDpXgMjhkSVWCNPnLA0ji0dKp1BZa3cZKbHjkaCjexZs0G52Dp22qYwFabem/B6trzGeNdPFgzBkL2EivvXY7a05ACFnukU3a2unX/7gP86WuP3eAbCNbMIZADVva7HLcN26V33H6ro+xMcQhYeV5lr5n6F6U7WDI6/w4sSaeybsEaudS38kXiALA0lyivJgLf0sUmVuG7HFp/IWDZ3Ux9G4KrHVhvmswlltjvzPmWcGTayNVb+TU5bWHhg3ywasb38DEJWOPSaod2aU1s/bawC7Aqx/f4YQhYg9OOTzdocjexVFyOAViz0oBFk9VJNeN7ylq/47zkOUfXacCizWzpn2HLG99TDpqnNUxOOzjbgAZ57WsMPgNrFrOANT/NAos2EqvvMZh8AlDO+J63MAQsEWnAoo3Ztv4dg6klVsaInXkqC1h2fg0FsGhXWLUCS8ASEbCEpNnConXDqhFYIk5qAUtQmgUWreX0vgNrL9bdiBWyDQdYstKARWs1sxNjMLHEuhmxgt4XYAlLAxatxaRuCZa4NwdYstIKvQIsYfO5IVhC3yFgyUqz505rP5UTm1hXI1by2wQsWWnOCGmNvz+LL7EAC4JapQGLlmg1o6oYLNE4NwHrU1RG0hlpwKLFJm/FqMoF6+e1ZS8n62caqHRPs4VF+9uejKr4JpZ3sJaiMpLOTrPAcm/V01EVXWIl0+q+C82tCagMSwOWb6wAC7D0pQHL3ZbVawJY0r8UBSxNabaw/Gyv9wBrIxZggcqgtLAFFmB1m56tRlVsiZVISy8JYOlMc0Zo3CrAAixzacAySxVgAZbRNGApt2rAOIltYsXTlk+TQUVOmj13fW3kOIkssQALVGanWWDpkGr8OAEsmBCbtgjWZU00bVVNGie5YCnY4wMsLjOVAVanmsiab9PB+icWYMGEwLTcLaypFZz2zd+scXJeYikHayltMKEpLWGBJb6CqrbRXYG1NGgw4fciiFywqLdIsC5mNWAxWKSme4BFvR+ml15tdxZvACz2sLyna8HyVMFFcctbYrHpDhP20sdPaznHTcsCi28Jmco+wVrX3NdGjJvWuy8B63UYj6/8RlpQutfZhZlmo+d3y+JkWvi9AU1qwsTvlda9HTKIEsZJZnrba4DlrPvZDbkHi3ECWICVlaaVLk6K6r0f+TABWGbBwonnnMyfEoClHKykWLbBQhOnUwKwdKbvl1iANUEThi1gkQasFmAxtCykD6cW1ASw2HQnrQGsr3FPTfSBlRJL6r05L8AiDVju0rdLLMAiDVhUELAAi/Ss9PHEosuRhNxG7wBWWU24LdhZ+ngTbavXDs8bvXOd3j/YPZEWfuszT2sgPRWs0KPRl/H0ru8Ai4kPWPmvHfo3+rICrI9wrxqB9SkqI2m16fX0XKXi1w5jG32ZDdZHKVifKrCWojKS1pk+/8BdwWuHeY2+PG5iJdOyvXpQE6aya7B+fi4q77WDhOa+L1PfEwIWEx+wPqKw+ocWYN2A9RHtFWCR7glWkNgAC7CYyi7S5y2sq3SQ27yDtRfrkJbsFWCRrgLrx6tUOshvDvsyscQ6pgV7BVik24MVtDTAAiwmvnOwgq4GWJG0XK8Ai3R+OrKFdUgHjc0jWDuxzmmxXgEW6Rqw1ihYQWtz05fxJVYkLdUrwCJdB9YpHXQ3wAIsJr4fsIL+BljbtFCvAIt0A7CCjeYJrK1Y0fRkrxbAIv0wHdtz/z8d7DTzfRldYsXTc70CLNLtwFrX33Sw1QBLglgLYJHuA1aw1gBrvlgfwCLdBaxgsfkAayNW+rVnbbcDFunH6f1YN8vVjix7fRlbYl289qSvBwGLdEOw/h/qlr36Fcs9WJ85lzMAFunmYIVgXyzA+ky5/AqwSLcGKwQHYlkG61esm9eecLUoYJFuC1aw34z2ZWSJdffa437jGbBIt0rvPppD8CEWYA0kq3NNmMpewXLi1f9iAdbPa4/gquBdLqWNqQxYgKUbrH9iZb12/2vbuzamMmA5EMteXy7LtiOL5rxirgDLXdrfFtb2kTOD6r2MaNVgdSOrlh/2sEhngOXIqz1Yi432AKweZg0b30xlwLLfFlMtsYlVNk5aX3gFWKQBSxtYI/vy9D1h8Ws3vUx0KFiv328ZX/mNtJx0zYlE8CSWvZ5P/WJ9yWu3uo5hQk2Y+J3SQjc+nIH1AqzUa3fCCrCapxd/zesCyzZYB7HKX7uLVq7AWmgFV6XUfSoDlvIP5NQSq/K121olCCycaMCJgNMIwAKsUzrjYqu5NUGTjBKVmS847XYLK9jry8tNrAZHklhSza6JWE3Y0e+QdrvAChZ7vuEmlp70o6UJTAAWYNk6J9STZuIDFmABFmCRlpJeAQuwAIu0HrCc77mbBWsvFmCRNgaWj8e5WwcrtcSyP74/t/cfkjaQ3o9vR15Z7fnTb0w6GN9MZcACLMACLNLS0sctDz8nhPbB+r9HAYuJbxSs7x0PNxtYZnt+16WAxcS3DdbLiVeABVikLYDl7ZefAQuwSGtJR6/a8XFBgwOw/qwrYDHxbYK1/oL1cXEBlt2e33YqYDHxrYK1SXu4YBSwAIu0EbA+9r0CLMAibQYss2R56PnoJhZgMfH1p+N3yn7siuWj52NLLMBi4lsCa3uj7M+/2rsb5wVYgEXaKlifxdrNg4AFWKQNg7UslrhyCNavWIDFxFefTjzsbZc29WwGLz0fWWIBFhPfEFi7Z70d03aeJANYgEXaPFjKyXLY84DFxHcNlmKyXPZ8ZBMLsJj4nsDSaZbbnj8vsQCLia89nfqBlfRrq9YKsACLtA2w9j9hd/naerUCLMAi7Q4sDWbR8+dNLMBi4nsF6/N5yV5b0fPnJRZgMfGVp1NbWLmvLfdEkJ4HLCa+YbDWtfa1RT2IgZ4HLLofsO5em4ceiwbrWyzAYuIDloCnZ9GX8fRxiaXnXS6lje4HrMrX5vkLxsFaJLbjwSePPvpWSStJ708aWr729LsDnfb8bhZvwVpsN7rfGVj/fwT3OJJp165LrPfoWbz7PNLHT1m9mfiA1fJIGjjVuSYGW48lltTxzcQHrI5Hkr+RblqUtu1U79xNLAvjm4lvP3343rv+tbEin5KRPe8OrN2QfOU30lLSw88YlO7W2hwnxxsZfMwGJn6XtNEtjuaUMKoepA+3igKWybSb1cUDsBgngAVYWVFaPSf7eq+pRzUw8QHLAVg40YSTcd2ffFQDE98eWF9dbLgmaGJ/kGctsJj4qtP7PgasCZowEAGLNGA9BovBAlikAUvPHhZpXem8LSwqaASs/zsZsEhbAOvKKyqoO73rZcAiDVikAQuwSAMWacAqTHMTsd30+WfrqInB9PGZWDytgbR2sFbAMpw+3H8FWKT1g0VNAAuwSAMWacACLNKARbocrC+xAIu0yvR5z52a2Ezvl1iARVo5WD9eURPAAizSgEUasACLNGCRLgPrf7EAi7TGdGQLiwoaTe+WWIBFWjdY/7yigoAFWKQBizRgARZpwCJdCNamswGLNGCRFpmOdTZgkVaUjn7oUkHAAizSssHaDGEqCFiARRqwSEsBKyEWYJEGLNJi0ndLLMAiLTod/8ilgoBlBqzU35DWmI4PYCpoNV0Hlq53SfcDFhU0B1ZcLMAiDVik5aRvlliARRqwSAMWYJFukE6cIVBBwAIs0pLB2g1fKugArKhYgEUasEgLSl8vsQCLNGCRBizAIv08nTo/oIKAJeS4l9JG97sAaz94qaAHsGJiFb32IrHR/YBFBRWmkzP68APQ1hrdD1hUsHV65oxWBRZ7WKRfG68AK5o23ZqBxaY76dFg/VEI1kLLsCRdwctNLL4lJK0BrMPIrX9trCiwZFLPX31PaAas/Zh85TfSQtL+tl/rdmvtj5NttxufDUz8Hmm2XzMpYVQB1m36P8W/xIT/s9ibAAAAAElFTkSuQmCC';

/** The same town in the dark theme's colours. */
export const FIND_MY_MAP_DARK_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAABLAAAAKACAMAAAC7VXFqAAAAHlBMVEUqLDAcO1UiOSo7PkRbU0BKQzQwMjc7gvb///8kNk9ORUZDAAAnhElEQVR42u3d6ZqjKhSF4QTb3P8ln+dUV3U5gAIy7OHjb69Kmw28QaLmtYhsr7uWkyEdbev656etKzURn87oL0816YAJA1F2+ncGAJYqsJLd5QssBgtgUUHAAizSgEUasACLNGABFmAxWACLCkpL53xH4g+sz23b/gekVad3YFET4eltb1ETwHIJ1vUcoIKABVik5aQBC7AAizRgkQYswCINWIAFWIAFWIAlPr3tK8ACLMCiJmrAoiaA5R6slZoAFmCRFp0uWmJRQcACLNKARRqwAIs0YBlK727MoSaABVjURAdYiZ5yCNaS/yekbaTLwaKCc9J5YHmqCYMFsKgJYAEWaQ1gZYhFBQELsEhPTZcssajgvPT9JwtgMVgAiwqKAyvVT4DFYAEsKghYgEUasEgDFmCRBizAAiyGFmBRQcACLNICwMoXiwpOS2dcfgJYDBYPacDSBVaylwCLwgAWFQQswCINWKQBC7BIAxZgARZDC7Co4Mx0zi2fgEVhvIG1UhPpYKX7SP27LGwMFqfp/CUWFXQK1iKxMVgAC7AUgrU4bQwWwAKs1ulGk3PbR3YFYg+LNGBdpbVM5XUuWGy6kwas+/RCu11g8S0hUxmwcl4bRW6XJe36MquLnIKV20hLTdd/fFveINnvlSjr+S1YzAbAGpVWd8Ix6YsfRhVgAdZlmh2Se7D48AEswLpPsxtScZ5TVO+C6QAqM9K7k3Zq8gAsnHiwbSKm+wFLDVj3HeQLLDTx2P2ABViANe4rHQY5YAEWYLX6fpiBKB+sIrGoIGBp3cMibSINWKLTJXvugEVhAIsKCgEro3sAi8IAFhUELMAiDVikAeshWNwW7C+de/szFZySzuwedxVksADWypQQ3DuAdXpiSP6fkDaULvoMp4Jj02XrX08VZLAAFmABFmCRBizSgAVYpAELsACLwQJYVBCwAIs0YJEuS2f/MjdgURh/YF2KRQUng0VNAIt0/rWJVBCwAIs0YJEGLMAiDViABVgMLcCigsPSuTfmABaFASwqKAisvN/lBiwKA1hUELAAi7QksHLmBRUELMAiLSENWIAFWKQBi/SjdP6eO2BRGMCigmLAuvMKsCgMYFFBwAIs0oBFGrAAi3QTsFZqAliARVp0OmdmUEHAAizSgEU6kc5+GBZgURjAooKSwKImgEUasAALsEgDFmnAAizSgAVYZmtS1hgsgHUzN6jg4HTBjTldj2SR2BgsvtMZH+ZUcBpYF14tThuDBbAAq3E6PJuT2z6xzg97WKQB6ybdYeKFq6YULDbdSQPWfVrZGiHktpZg8S0hUxmw1rzBQivH6h9aOb2zlnxJ6BWs7EZaaJr9ktvd2qb1DrXt9pW3XcL4PqeZ+J3ToqfxKkAsfT0fnjXAAqyqNCc190ssPnwaa3VrFmDdpIv+ZFQaSarOc8rrnT89RI6T0enQrjUFy1PvFCNHe7RtIusDqwQs90us0La1BctH77zQxPfkBKzsdGjfLr0CLD1g0UWAJSwd+rRGCyzAevwFMYNcHVgrNUmlQ78GWL33sEhbSmdPEMcVDH0bYAEWacBqlg5hoFiA5Qms9HAALMCqS4cRLeIVYNkFq9VdEYBFTY7pEIaKtbuQF7BSYGXffigtXTE0FL7LnunbW20d1mTzaKtx7efW5y1Y7up9m1Z88A1GB5MTsC7TIYwWC7BMgtXwIw2wbp4g7hisEIaLBVj2wGq+DPc9Oe+WWH7BCmG4WCtg2QKr294BYAHWIR3Gt/0CC7C0g9V1uxOwAGubDjMaYNkBa8BXNIDFlPhJB8ACrPr0oC1PwGJK/E0HwAKs6vSwPU/AYkp8pQNgAVZteuB48QnWtVgeayLBK8DSCdbgIeNwNQFYDe6f6LHAAix9YE0YNIAFWIAFWDXpScMGsHyDFQALsCrS88ZNACzHYAXAAqyKdAhTxQIswJrnFWBpAyvMbj7BWpkSQhZYL8DSBFaY3/wMluslFmABFmBdp4OMBlgOp0QALMAqTIegQyzAAizAAqwQlIgFWIDVbc8dsJSAFWQ1wPI1JaQssAJg6QArBD1iARZgAZZvsEJQJJY9sGJiARZgAZa8r5QrxDIzWC6XWK6mRBADVgAs+WCFoEoswAIswHIMVgi6xAIswOr1MCzAkg9WCMrEAizA6rbAAqwUWK+iP+mXDkGbWP1rMiidBZb6d6kMLBf1Xkrb9x8VHU6fdAjqxOpek1HpXLB0v0t9YM2tySKxARZg3TzWHbAkgrU4bWIGSwj6xLIzlQFLkld/wQo++CnsSymDJQSFYgGWyppczSA5C6zpXsnsSyGHE4JGsQCrw3HPnaU6wPJ6wg5YgFUGlvkmCCwvBFWB9cpvPdJBRxtak8L0s3l6+PEDq7u1okdiDKzZo0peWsThhKBcrMt3qWE2H35xeMoXPyKmxEyvAAuwGje7p0LJJZazKSFngQVYYsEKAbFanefU9s7u4byOpwRgWQTLzkZnX7AUDRbAmi3W6YwQsKJguf5iptUulv7BAliABViABViABVjTwWp6OCHoFwuw7KSF3JjzAiyhm+6AJQustFiANXSBBViABVjJdMYSC7AAC7BCMCAWYBlKiwDrBViABViABVg2wJp3a6M6sIzeeJq+/dnSu8xKC9hzd1VvVU9rCEGxWIAFWP0WWIAFWIAFWBnp6WC9AAuwAOsGrJRY/sD6TAbrBViABVg3acACLMACLMDSmB7vVeRLWsACLMACrKz0xAXWC7AAC7AAqywNWIAFWIClJw1YgAVYSsBaAWvs0AQswAKswnRqieV2AgEWYAEWYOlJT/EKsAALsACrKj0DrA9gARZgAVZVGrAAC7AAS08asAALsABLURqwxIH1KvqTtmkbYM2sYLP07pFMH6vvsjw90qsdWE7rfZ0GLMC6WWIxgYYusKh3DlhL0X/QMG0GrGkVbJfOAMvAu6xJTwPLab0Fg2XjEcmAZT3ddUABFmABFmC1TXccToAFWIAFWK3TvQbT4dsO6i0arI9erwDL2wTqM5YOdafegAVYeWBFxWIC9RmtqQ8K6g1YgJWVBqxhmxifdNmpt2ywPmq9AiyvE6jlIAIswAIswOqdbqUVYKkD66PVK8ByPoGKh0/0tY+PenVV76W0ARZgAdaDdD5Wqdc+Vl3Mu1wkNhHdr9Qr02CtgFWQvh41169dB9bitAEWYN0ssQCrNB2KpuC26B750beH9Xnp9AqwdL5LYZNWKlhsugMWYN2nvS0ydjfmZFvCt4RKvySe6ZVHsGjZlGT2zqnmnFTngPXKb13SCrwaXpOitOmzk2a7tdPGdzod/UlCMfNSXFrM4aj26vJdqjw9GQmW78kJWIDVpTndT2ECARZgKRRLy3nOs965mD1MoC7pFbAGgNWl2fNK32ABrPFgpStOBWXvsGjdwDI0WAALsABLv1gvwGICAZZesHodjlavAAuCAMvZprtcsV6AxQQCLMCKpXV6ZQisK7GYQM3TuwtJqInCg1fplcUJBFjUG7Ay0hq9YgJBEPUeCpagGyFl3/Bs/MbTyO3PBt8l9eZpDcOe3yiGKyYQE4h6A5agR5AygZhAfdOHX6mnJkrB+qjwyjpYKxNoHFi/DyCjggrBEkCW08FynkJMIMASBtar7E/GpGd/OyixJgPSV2B5rUm/9DVYVFATWFPJ8jtYAAuwNIC1FP0Ho9Izr72SWpPO6RuwXNakW3q9BYsKqgJrClm+BwtgDQXr8kc/qKA+sD6zvAIswAIswKpIT7oTxz1Y55+dYgIBFmDlpIddeMVgufqdPCYQYAFWXnrQdaIMFsACLMBqkR5yWTuDBbDGpWM35lBBK2D1NIvBAlhTwdp4RQXtgNXHLCYQYAEWYHVL97zBmcECWIAFWK3T3R7HwGA5X31NTQALsJ6nuzw7hsFynkbUpFM6vudOBY2C9ar+kR26H7BkgbX1igpaBqvwAaV0P2ABFmBJSd/ccEP3AxZgARZpwKKCgAVYpKeDtVKTbunEnjsVBCzSRenDJz816Q3WzisqCFikAQuwAIs0YFFBwAIs0oAFWC5qspQ2hhZpwAKsWFskNoYWacCakY78xnbJay9OG0OLdBqsL7GoSXE6Z+ZtwVpc88MeFuln6f0Sy9y7lDFXxYPFpjtpwLpPe1lcPAGLbwmZyqTzwKLlUlKwh8UYLAfrld9IC0y7Olup360V05e7jULGd2GjMN3S67Y5OFt58sWPp3GyrTFzB7Cy0r2m+21TBBbjBLAA6z6tbP803f5sW3O3+vTOmppNTCDA0gmW95ZNVLwd/kLcYAEswBKc9nzJbHYZHxL1xC3AspfO2nOngmrAyj/6soVkSboHUXVw9XyXRWCNPxKr6awFFhVsApbdwowjqswtwAIsKkhhroUaQVQmXIAFWFTQZ2FkEtVgZ74bWCsTCLAEgmV2v06PUI3gYtddQTobLCpo/62KIqrZ/57tFmDJT+d9SUgFr/6k4PZDcWm5RLU/pMNr9an3BViax4mYdPLOZyqYdfOzvoNXQ9TuuBseaHrBBViABVjzD14hUal32XHBBViAZTF9/GQWefBqiKoftr0WXIAFWOrTybkm5+AlEbXer6Ia1aT7DtcTsP40P90knfyVeip4O/tnH7wyorrWZNiCK+vTDbBGgBUZWO5qUjT/xx+8GqJmdWj/BRdgAdbkdLUAIw5e0SpKUvcP+UoRsABrVLqJAWP9FH+iJ7D7+36lCFiA1TXdWoFWB696L0rJIB/5lSJgdUyvxsHq6UCzCSSXKFtTYtBXioDVFawLr5S+y1EUlBy8ylWU1SnRecGVeKw7BAHWeKTywTJwomd8SnRccAEWYJ3TkzhIXjiq7ESPKfGd7rDgAizAqrhQqvP8l/VEu6xFFFMie2g96opDp1BvV2BJQmq3Ea2BKAZ5xfdQD3v1BNbP5bTU+2n68sacmcctDKn4cUu7i5hB3jD9YOBtwSq5vZreKQArWkYZz5Kbj9RnGli3qygGeed0xWDcrbAKruGi3grAEraUKnqXEk70GORj0kXD87TEyruGi3oLBUvsplThuxxAFMNWWDpryN6AlXKLegsCS+6m1Gc8WJerKIatgvT1KM4D6/L2auodS9/suTe+hUvoptQQsApO9GBC1Sd+bGSXgRUfItR7zApL3Olexwq2vugAJrSmk8O9YuDnjhXAqn5tcSupQRUsu+iAiW8/3QKsXLcAq+y1J13gnbVmGQVW5iqKqewsvdtq6fVYCC4cvX9tyUhNqCCLd9J3YvV7LAS35sTT8q5BkPMEeCYn6Vuwuj/4FLAEfr0ns4JMTtIZYP1+Kd/rOVw+wZJ8DcKAmiyljclJugis+GOIej341GK9d/WSe6HU57NIbExO0jVgJc5j+rqlt94tLxlpc/Oe1vZd9E9RF5H2kI6BlUqPWXCpqeDX1Lo43esJliqkaurN5CSdQugk1qfspwgau9XoXXacgJl7Uq3B6oKU1BHL5CSdvcT6VN0q8qft1ry0Vr5xvtvEGrYnZWTEMjlJZ4P1bCobcuvh13uVS6ybe1B8jNh/I/GV30iLS3eZlL8TpeXsnrTgelzvhtcglICV80QpV7OBid83rfYLmWZg9V9wdevLThdK3YFVgBRg+UkvtFywWvZO/4vmn42TAVdzxjaxKpECLBFpuKg/zWnVO7sLsjv0/MgF191xj77k/OZid85OWv4JTjzfNVExWOK77q2PZMiCK3Ykc++LOR0yZz7o82wP1v1gGQPWkAXXvyOZo9TFf3h9zgdYOsCii/yB9Z3uuOCScYvx97v8kyUWI/Y5WJQRsAYcSacF1/Rftfp+l5lLLEYshSGtAqwOO1wTf3oPsACLtAewhMJVfw0CYAEW6d5g/dn81ODU457p1sUtxuXvMnMTixFLYUhnp8/LACnHPQquzF9ar3iXeUssxmC8fW6fQkbaYfo0qaQddxe3Cn9DqvJdJn+JgjGY97QGCkNaHVjNnsNV+LAWwAIs0oD1NF3oVup0b8hxJ3+dkDEIWKR9gJUBV2olNf64U0ssxiBgkfYF1nf65kL3yUwAFmCRbr5S2Yul813mPEEYsACLtPq0DbBkplObWFQQsEgDlrx0YolFBQGLNGABFmCRBiwqCFiARRqwPIG1E4sKAhbpBmCt1KRxOr7EooKARbo2fVhiURPAAizSgAVY1ASwSAOWDrC2YlFBwCINWBLT0SUWFQQs0oAFWIBFGrCoIGABFml5YH2JRU06gbURiwrmgPUp+g9Iu0nvl1jUpG06tsSigoBFGrAAC7BIAxYVBCzAIg1YzsD6FYsKAhZpwJKZjiyxqGAmWEvRf0DaR/oMFjVpmM4AiwoCFukCsLZiURPAAizSktOANQasf2JRQcAiDVhC0+cllquaLKWNoUUasAAr1haJjaFFGrAUgrU4bQwt0oDVOl0wAXebWE75YQ+LdB+wVhPvUtac3dZX1IGx6U5aZXp/0tL9SLwtMmrA4ltCJifpHLAWWjYlmfU+bWIxBjPA+vp+8ZXfSEtLOzxnqdyvFdaXhyeOMb55q5PTHs9Z6iDxOU6OP1bL3OGtJtKcweRosp9QTCDAAqxzGikenOW07R3AAizdYOFEg00TPYNlv8nCBOoHVkwsKog+2VuwDBZWWAPSl0ssKqgCLLoIsACLCjYBizICFhUELD17WKQ9pQ9bLNSkI1gRsaggg4V0HVgrYPVJXy2xqCCDhXQtWNQEsACLNGABFmAVNW6yJM3zsGal9w92pyY8rYF0dXq/I0xNuqR3T2ygJoBFugFY/C4hYAEWacAiDViARRqwFIJ12HangoBFuiR9mErUpE869T0hFQQs0nVgfc0kagJYQsD6FP0HpJ2kT2BRkx7pNFhUELBIA5ZYsPZiUUHAIg1Y8tKJJRYVBCzSBenjJz81ASzAIq0ArL/ziJoAlhywlqL/gLSDdBQsKtg+ndjEooKARRqwBKbjSywqCFik89Onz31qAliARVo+WN+ziJoAFmCRBizAim5iUUHAIg1YEtPRJRYVBCzSgAVYgEXaXvp8mkJNAAuwSIsH62cOUZMBYG3EooKARRqwRKZjSywqCFikAQuwAIu0uXTkJIUKAhZgkZYO1r8ZRAVHgEW9AYs0YFFvwCLNBKKC1BuwSAs4RWECAVbn9FLaGCyk2VPhS45YWyQ2BgtpvrVSeBnJ4rQxWEgDVut05WTcVtwTP+xhkQasdFrs9JUFFpvupLm37T69+G27kl9bwreETGXStwus10K7W5Y86R0e55ML1t+x+MpvpIWljZ+ftNywlduXsQ8JxjcTf2xa/flJb7AYJ4AFWDlpzmAy91P48BkN1m/RqaCKg0eMJyc5DXpn+2EPWKPSkSUWFXz8JzjRYs9E+GBJ/HY6Ewiw5qbRhAkEWIAFWLa/zwEsKtgVrH9lp4JPwaKMDtLJPXcq2DV9/pygJgwW0gVgHbyigoAlA6xX2Z+QNp1Og0UFe6ajm1hUkMFCGrBkg7VZYlFBBgvpy3R6C4sK9k3Hzgmp4Kn9fepGwc2KpE2nUwssKtg7va88NUk/reHmhmnSntLXYFHBfukYWFQQsEgDlnCw/i89NQEs0oAlOb0rPTUBLNL36eSeOxUErMnpN4OFdBqsdaUmgCUKrPf7zWAhDVjiwPq/+NQkBtb7/aYwpAFLRHpXfGqSAOv9flMY0rEPeWoCWCLB+rvOojCk91OGmgCWVLAuzGJoARYVHAvWX7GoySVYKbMYWoBFBYekD0ssanIHVhQthhZgUUHAkgrWySyGlpv04ZyEmgCWCrD2ZjG0HIL1NWGoyTSwvjqAmmzS72uwNmYxtACLCo5J7zuAmnynvzy6BevHLIYWYFFBwJqU/odRDlhfaDG0vKSPX6tTE8Camt5BlAvW1x2HDC1fYP29cJGazAPr/y7wXZOTQu+ixtACLCrYPb3rAr81iQr0Lm0MLcCigoDVOZ3k513RGFqG0ytgAdbU9PV66V3ZGFpmwfoDWGLA+rOurmpyf4L3ftAYWqbB+usVNZmQ3naCl5pk7ki9nzUGImBRQcB6mC7YQn8/bwxEwKKCgFV5s03hd37vNo2BaCR92sKiJlPB+hLL6LusgaYVWNwqbQ6sb6+oyYz0foll7l3WI9MSrA1aDETAIq0crKVHewpMa7C+0WIgAhbpnmAt6lobXHqAxZ2HetPnLSxqUp5+PruPV2Jpbm1deXdsDHLFYK1mwVIxyw/fE05oo66sEgTW3/8BJpSCNedIaPdgCR9VXTl5D2mfosKQnpa+AQtIbpcljXpnB5aOUTVEkkFgHfe1btqyvAoa6XaUzD8T6dWU9fxuE0v0cb+HtsH/XaZaplDReSIyECw+fK7FEgnWe1Kb9x8LKDpnMPcLLFa0gPWbfk9vr8n/fdfzG/vt6gyxaNguBbOk8rVJF6V3nx1Tj+Qtqck4Gm+ciJ1AgCUQrLIlVqsjectsso5LkCYuJ1DeJAGVIenKc8JnR/KW3oQeIcN2MlhXc4QKmgPrraa9lkX28THIAQuweh3JW11TdNwMcsDyCVaRWFmv/VbbdL4FBjlg2U/XLbGuX/utvel/MwzyZunMz3QqqBCst5F2eKt23gxT4glYlzOECmoC622rfb+rz+/N2Dbe19UNnEvR7Z6O0pE7n6ngvHTk2WRFr/222Oy/VaYEYClNx/sj57XfZluyjBbfKlPiMp34RAcVTWC9jberMhp9y0yJW7B28wNUlID1dtDuymj5vTMlAEsLWGmx/FiVvbtjvApMIMCSms5YYjmx6ngFwE0ZHRSECQRY2sByYtV7X8HcMrpz3NsESp2AgIpEsPxgdaxgQRm9FMk7WPvZASoCwNr2ydsXVg/A8oTWd7kAC1Qmpk994s+qp2C5MsvVRRCAJRwsp1g9B+vlaVmavALC2gRKfocOKjLAcjzRGoDV65eoVRXTKFiHDV5QkQCWebGya/Ks6G/PagEWqPRNv10sscpq8rzobtECLFDpl/4aa9bBqqhgm6K/PaplaQKtgCUo/W+Y2QWruoLtiu4OrbcpsP4Aloj0boRZ3MR6WMHGRfeKlh2wjhdVg8q49Hl4WVpitalghy7yuNQCLNLP0vGRZQOslhXs1UUed7UAi3RVOj2qdIPVo4L9v+lw1NROoItHL4FK3/T1iNK5idWzgv27yP0FpqrAOj0XAFT6pTOGk6Yl1pAKjuoi92oBFumKH4pQANbYCo7tUMdoARbpn3TBKBIL1qwK/v7Jp+g/eJJ2idbEet+mr54eLvm4NaYLR5CsTSwBFZzYob7Q0gHWClgd0zXDR8ASS1S9d3+yFP0HjdJO1BJT7xuw5h6J3XTtyJkGltB6yzkcB5eXApbP9JNRMxissRVcSpvI7rePFmC5ST8eMWM2sfKOeJnehHe/VbSE1fvyFzshqDrdZrh0XWLtNKj5G8D6+HgUhEywIr9/B0HF6aXpZYddwDpC8PgFHvCjdQ9ryI6AqAZYM9K9FwGtR0lbsFoesPNN95q0zYvifYOlufUYII02sRL1bjZ6Aas0bUqtkRW83MLapRfaSKoaLbE6f701A6x/w/GV3wSn1V/2UF6TJ3NtOyHMgtJxDPYeF/VgjTrs8XPeFlia6ZowlyeDpXgMjhkSVWCNPnLA0ji0dKp1BZa3cZKbHjkaCjexZs0G52Dp22qYwFabem/B6trzGeNdPFgzBkL2EivvXY7a05ACFnukU3a2unX/7gP86WuP3eAbCNbMIZADVva7HLcN26V33H6ro+xMcQhYeV5lr5n6F6U7WDI6/w4sSaeybsEaudS38kXiALA0lyivJgLf0sUmVuG7HFp/IWDZ3Ux9G4KrHVhvmswlltjvzPmWcGTayNVb+TU5bWHhg3ywasb38DEJWOPSaod2aU1s/bawC7Aqx/f4YQhYg9OOTzdocjexVFyOAViz0oBFk9VJNeN7ylq/47zkOUfXacCizWzpn2HLG99TDpqnNUxOOzjbgAZ57WsMPgNrFrOANT/NAos2EqvvMZh8AlDO+J63MAQsEWnAoo3Ztv4dg6klVsaInXkqC1h2fg0FsGhXWLUCS8ASEbCEpNnConXDqhFYIk5qAUtQmgUWreX0vgNrL9bdiBWyDQdYstKARWs1sxNjMLHEuhmxgt4XYAlLAxatxaRuCZa4NwdYstIKvQIsYfO5IVhC3yFgyUqz505rP5UTm1hXI1by2wQsWWnOCGmNvz+LL7EAC4JapQGLlmg1o6oYLNE4NwHrU1RG0hlpwKLFJm/FqMoF6+e1ZS8n62caqHRPs4VF+9uejKr4JpZ3sJaiMpLOTrPAcm/V01EVXWIl0+q+C82tCagMSwOWb6wAC7D0pQHL3ZbVawJY0r8UBSxNabaw/Gyv9wBrIxZggcqgtLAFFmB1m56tRlVsiZVISy8JYOlMc0Zo3CrAAixzacAySxVgAZbRNGApt2rAOIltYsXTlk+TQUVOmj13fW3kOIkssQALVGanWWDpkGr8OAEsmBCbtgjWZU00bVVNGie5YCnY4wMsLjOVAVanmsiab9PB+icWYMGEwLTcLaypFZz2zd+scXJeYikHayltMKEpLWGBJb6CqrbRXYG1NGgw4fciiFywqLdIsC5mNWAxWKSme4BFvR+ml15tdxZvACz2sLyna8HyVMFFcctbYrHpDhP20sdPaznHTcsCi28Jmco+wVrX3NdGjJvWuy8B63UYj6/8RlpQutfZhZlmo+d3y+JkWvi9AU1qwsTvlda9HTKIEsZJZnrba4DlrPvZDbkHi3ECWICVlaaVLk6K6r0f+TABWGbBwonnnMyfEoClHKykWLbBQhOnUwKwdKbvl1iANUEThi1gkQasFmAxtCykD6cW1ASw2HQnrQGsr3FPTfSBlRJL6r05L8AiDVju0rdLLMAiDVhUELAAi/Ss9PHEosuRhNxG7wBWWU24LdhZ+ngTbavXDs8bvXOd3j/YPZEWfuszT2sgPRWs0KPRl/H0ru8Ai4kPWPmvHfo3+rICrI9wrxqB9SkqI2m16fX0XKXi1w5jG32ZDdZHKVifKrCWojKS1pk+/8BdwWuHeY2+PG5iJdOyvXpQE6aya7B+fi4q77WDhOa+L1PfEwIWEx+wPqKw+ocWYN2A9RHtFWCR7glWkNgAC7CYyi7S5y2sq3SQ27yDtRfrkJbsFWCRrgLrx6tUOshvDvsyscQ6pgV7BVik24MVtDTAAiwmvnOwgq4GWJG0XK8Ai3R+OrKFdUgHjc0jWDuxzmmxXgEW6Rqw1ihYQWtz05fxJVYkLdUrwCJdB9YpHXQ3wAIsJr4fsIL+BljbtFCvAIt0A7CCjeYJrK1Y0fRkrxbAIv0wHdtz/z8d7DTzfRldYsXTc70CLNLtwFrX33Sw1QBLglgLYJHuA1aw1gBrvlgfwCLdBaxgsfkAayNW+rVnbbcDFunH6f1YN8vVjix7fRlbYl289qSvBwGLdEOw/h/qlr36Fcs9WJ85lzMAFunmYIVgXyzA+ky5/AqwSLcGKwQHYlkG61esm9eecLUoYJFuC1aw34z2ZWSJdffa437jGbBIt0rvPppD8CEWYA0kq3NNmMpewXLi1f9iAdbPa4/gquBdLqWNqQxYgKUbrH9iZb12/2vbuzamMmA5EMteXy7LtiOL5rxirgDLXdrfFtb2kTOD6r2MaNVgdSOrlh/2sEhngOXIqz1Yi432AKweZg0b30xlwLLfFlMtsYlVNk5aX3gFWKQBSxtYI/vy9D1h8Ws3vUx0KFiv328ZX/mNtJx0zYlE8CSWvZ5P/WJ9yWu3uo5hQk2Y+J3SQjc+nIH1AqzUa3fCCrCapxd/zesCyzZYB7HKX7uLVq7AWmgFV6XUfSoDlvIP5NQSq/K121olCCycaMCJgNMIwAKsUzrjYqu5NUGTjBKVmS847XYLK9jry8tNrAZHklhSza6JWE3Y0e+QdrvAChZ7vuEmlp70o6UJTAAWYNk6J9STZuIDFmABFmCRlpJeAQuwAIu0HrCc77mbBWsvFmCRNgaWj8e5WwcrtcSyP74/t/cfkjaQ3o9vR15Z7fnTb0w6GN9MZcACLMACLNLS0sctDz8nhPbB+r9HAYuJbxSs7x0PNxtYZnt+16WAxcS3DdbLiVeABVikLYDl7ZefAQuwSGtJR6/a8XFBgwOw/qwrYDHxbYK1/oL1cXEBlt2e33YqYDHxrYK1SXu4YBSwAIu0EbA+9r0CLMAibQYss2R56PnoJhZgMfH1p+N3yn7siuWj52NLLMBi4lsCa3uj7M+/2rsb5wVYgEXaKlifxdrNg4AFWKQNg7UslrhyCNavWIDFxFefTjzsbZc29WwGLz0fWWIBFhPfEFi7Z70d03aeJANYgEXaPFjKyXLY84DFxHcNlmKyXPZ8ZBMLsJj4nsDSaZbbnj8vsQCLia89nfqBlfRrq9YKsACLtA2w9j9hd/naerUCLMAi7Q4sDWbR8+dNLMBi4nsF6/N5yV5b0fPnJRZgMfGVp1NbWLmvLfdEkJ4HLCa+YbDWtfa1RT2IgZ4HLLofsO5em4ceiwbrWyzAYuIDloCnZ9GX8fRxiaXnXS6lje4HrMrX5vkLxsFaJLbjwSePPvpWSStJ708aWr729LsDnfb8bhZvwVpsN7rfGVj/fwT3OJJp165LrPfoWbz7PNLHT1m9mfiA1fJIGjjVuSYGW48lltTxzcQHrI5Hkr+RblqUtu1U79xNLAvjm4lvP3343rv+tbEin5KRPe8OrN2QfOU30lLSw88YlO7W2hwnxxsZfMwGJn6XtNEtjuaUMKoepA+3igKWybSb1cUDsBgngAVYWVFaPSf7eq+pRzUw8QHLAVg40YSTcd2ffFQDE98eWF9dbLgmaGJ/kGctsJj4qtP7PgasCZowEAGLNGA9BovBAlikAUvPHhZpXem8LSwqaASs/zsZsEhbAOvKKyqoO73rZcAiDVikAQuwSAMWacAqTHMTsd30+WfrqInB9PGZWDytgbR2sFbAMpw+3H8FWKT1g0VNAAuwSAMWacACLNKARbocrC+xAIu0yvR5z52a2Ezvl1iARVo5WD9eURPAAizSgEUasACLNGCRLgPrf7EAi7TGdGQLiwoaTe+WWIBFWjdY/7yigoAFWKQBizRgARZpwCJdCNamswGLNGCRFpmOdTZgkVaUjn7oUkHAAizSssHaDGEqCFiARRqwSEsBKyEWYJEGLNJi0ndLLMAiLTod/8ilgoBlBqzU35DWmI4PYCpoNV0Hlq53SfcDFhU0B1ZcLMAiDVik5aRvlliARRqwSAMWYJFukE6cIVBBwAIs0pLB2g1fKugArKhYgEUasEgLSl8vsQCLNGCRBizAIv08nTo/oIKAJeS4l9JG97sAaz94qaAHsGJiFb32IrHR/YBFBRWmkzP68APQ1hrdD1hUsHV65oxWBRZ7WKRfG68AK5o23ZqBxaY76dFg/VEI1kLLsCRdwctNLL4lJK0BrMPIrX9trCiwZFLPX31PaAas/Zh85TfSQtL+tl/rdmvtj5NttxufDUz8Hmm2XzMpYVQB1m36P8W/xIT/s9ibAAAAAElFTkSuQmCC';

export const FIND_MY_MAP_PX = { w: 1200, h: 640 };

/** How long the fixture's read takes (ms): long enough to see “Reading…”, short enough not to wait. */
export const FIND_MY_FIXTURE_READ_MS = 2500;

/** The People tab of the fixture Mac's Find My: made-up names, places and spots (`id`: the name's SHA-256, 12 hex). */
export const FIND_MY_PEOPLE: readonly HostFindMyPerson[] = [
  {
    id: 'db6613615969',
    name: 'Noor Visser',
    place: 'Home',
    address: 'Kerkpad, Wilgendam',
    when: 'Now',
    nearby: true,
    location: { lat: 52.7004, lon: 5.3978, accuracyM: 100 },
  },
  {
    id: 'ec426f0b76f2',
    name: 'Ruben Visser',
    place: 'Wilgendam',
    address: 'Stationsweg, Wilgendam',
    when: '5 min ago',
    nearby: false,
    location: { lat: 52.6968, lon: 5.4066, accuracyM: 100 },
  },
  {
    id: 'b6b64347cde5',
    name: 'Ilse de Wit',
    place: 'Oosterhaven',
    address: 'Havenkade, Oosterhaven',
    when: '18 min ago',
    nearby: false,
    location: { lat: 52.7071, lon: 5.4188, accuracyM: 100 },
  },
  {
    id: '9c651d225f5b',
    name: 'Sem Visser',
    place: null,
    address: null,
    when: null,
    nearby: false,
    location: null,
  },
];

/**
 * How the fixture Mac's Find My says the box reads it while nobody looks: its Find My connection reads it every 15
 * minutes because an automation waits for Ruben to get home (`fixtures-findmy-connection.ts`).
 */
export const FIND_MY_FIXTURE_BACKGROUND: NonNullable<HostFindMy['background']> = {
  everyMinutes: 15,
  automation: 'Tell me when Ruben gets home',
};

/** How a read ends: the people, nobody sharing, or someone at the Mac. */
export type FindMyFixtureEnd = 'people' | 'nobody' | 'in_use';

export interface FindMyFixture {
  /** `GET …/find-my`. */
  state(): HostsFixtureAnswer;
  /** `POST …/find-my/refresh`. */
  refresh(): HostsFixtureAnswer;
  /** `GET …/find-my/map`. */
  map(query: Record<string, string>): HostsFixtureAnswer;
}

const M_PER_DEG_LAT = 111_320;

/** Metres east and north of a centre (flat around a town, as near enough for a drawn map). */
export function findMyFixtureMetres(at: { lat: number; lon: number }, centre: { lat: number; lon: number }) {
  return {
    x: (at.lon - centre.lon) * M_PER_DEG_LAT * Math.cos((centre.lat * Math.PI) / 180),
    y: (at.lat - centre.lat) * M_PER_DEG_LAT,
  };
}

/** Everyone with a spot, with a 30 % margin and at least 600 m, as the Mac's map fits them. */
export function findMyFixtureFit(spots: readonly { lat: number; lon: number }[], w: number, h: number) {
  const lats = spots.map((s) => s.lat);
  const lons = spots.map((s) => s.lon);
  const centre = {
    lat: (Math.min(...lats) + Math.max(...lats)) / 2,
    lon: (Math.min(...lons) + Math.max(...lons)) / 2,
  };
  const far = findMyFixtureMetres({ lat: Math.max(...lats), lon: Math.max(...lons) }, centre);
  // Metres a point so the farthest fits the shorter and the longer side alike.
  const perPoint = Math.max((2 * Math.abs(far.x)) / w, (2 * Math.abs(far.y)) / h);
  return { ...centre, spanM: Math.max(600, perPoint * Math.min(w, h) * 1.3) };
}

const bad = (message: string): HostsFixtureAnswer => ({
  status: 400,
  body: { error: { code: 'bad_request', message, details: { code: 'invalid_value' } } },
});

export function createFindMyFixture({
  server,
  clock,
  blocked,
  end = 'people',
  background = null,
}: {
  server: string;
  clock: () => number;
  /** Why the Mac can't be read now (its helper, its screen), or null. */
  blocked: () => HostFindMyCode | null;
  end?: FindMyFixtureEnd;
  /** How a Find My connection reads this Mac while nobody looks (null: only while someone looks). */
  background?: HostFindMy['background'];
}): FindMyFixture {
  const st: {
    readingUntil: number | null;
    readAt: number | null;
    problem: HostFindMy['problem'];
    people: HostFindMyPerson[];
  } = { readingUntil: null, readAt: null, problem: null, people: [] };

  const iso = (t: number) => new Date(t).toISOString();
  /** The read finishes by the clock. */
  const settle = () => {
    const now = clock();
    if (st.readingUntil !== null && now >= st.readingUntil) {
      if (end === 'in_use') st.problem = { code: 'in_use' };
      else {
        const readAt = st.readingUntil;
        st.readAt = readAt;
        st.people =
          end === 'nobody'
            ? []
            : FIND_MY_PEOPLE.map((p) => ({
                ...p,
                rowAt: iso(readAt),
                seen: findMySeen(p.when, readAt),
                spot: p.location ? 'street' : null,
              }));
      }
      st.readingUntil = null;
    }
  };
  const view = (): HostFindMy => {
    settle();
    return {
      server,
      reading: st.readingUntil !== null,
      readAt: st.readAt === null ? null : iso(st.readAt),
      problem: st.problem,
      people: st.people,
      exact: null,
      background,
    };
  };
  const ok = (body: unknown): HostsFixtureAnswer => ({ status: 200, body });

  return {
    state: () => ok(view()),
    refresh() {
      settle();
      const now = clock();
      // One read at a time, and none while the last is fresh.
      if (st.readingUntil !== null) return ok(view());
      if (st.readAt !== null && !st.problem && now - st.readAt < HOST_FIND_MY_AGAIN_MS) return ok(view());
      const no = blocked();
      if (no) {
        st.problem = { code: no };
        return ok(view());
      }
      st.problem = null;
      st.readingUntil = now + FIND_MY_FIXTURE_READ_MS;
      return ok(view());
    },
    map(query) {
      const parsed = HostFindMyMapQuery.safeParse(query);
      if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'That isn’t a map.');
      settle();
      const q = parsed.data;
      const located = st.people.filter((p) => p.location);
      const spots = located.map((p) => p.location as NonNullable<HostFindMyPerson['location']>);
      if (q.lat === undefined && spots.length === 0) return bad('Nobody has a place to show.');
      const region =
        q.lat !== undefined && q.lon !== undefined && q.spanM !== undefined
          ? { lat: q.lat, lon: q.lon, spanM: q.spanM }
          : findMyFixtureFit(spots, q.w, q.h);
      const perPoint = region.spanM / Math.min(q.w, q.h);
      const points: HostFindMyMap['points'] = [];
      for (const p of located) {
        const m = findMyFixtureMetres(p.location as NonNullable<HostFindMyPerson['location']>, region);
        const x = q.w / 2 + m.x / perPoint;
        const y = q.h / 2 - m.y / perPoint;
        if (x >= 0 && x <= q.w && y >= 0 && y <= q.h) points.push({ person: p.id, x, y });
      }
      const map: HostFindMyMap = {
        server,
        imageB64: q.dark ? FIND_MY_MAP_DARK_PNG_B64 : FIND_MY_MAP_LIGHT_PNG_B64,
        format: 'png',
        w: FIND_MY_MAP_PX.w,
        h: FIND_MY_MAP_PX.h,
        points,
        lat: region.lat,
        lon: region.lon,
        spanM: Math.round(region.spanM),
      };
      return ok(map);
    },
  };
}
