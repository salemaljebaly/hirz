# Decoys

A decoy is a real key that opens nothing and that nobody uses. When somebody tries it, they have read what they should not.

1. In the project open **Decoys** and plant one: an AWS access key or an OpenAI key.
2. Put it in a folder that no program of yours reads. A program that uses it sets it off.

A folder where changes need an approval takes no decoy, because the request would tell everybody what it is. Choose another folder.

Others in the project see ordinary secrets. Only those with the right to plant decoys see that they are none.

## When it is tried

The administrators of the project are told when and from which address, and the event `decoy.used` goes to your webhooks. Each address is one alert a day, however often it tries. **Who tried it** shows all of them.

Whoever has this key may have read the secrets beside it. Change those.

|        | How we know                                                                    | How soon                                      |
| ------ | ------------------------------------------------------------------------------ | --------------------------------------------- |
| AWS    | The log of the account (CloudTrail)                                            | When AWS writes it, usually within 15 minutes |
| OpenAI | A planted address in `OPENAI_BASE_URL`, and the time of the last use at OpenAI | At once, or within a few minutes              |

- The connection to AWS needs `cloudtrail:LookupEvents` besides the rights to make users. Without it you learn when the key was used, but not from where.
- The log of AWS leaves some requests out, such as reading a file in S3. Of those you are told after 20 minutes, without the address.
- OpenAI does not say from where a key was used. Only the planted address does. It is an address of your own server, so somebody who looks closely can recognise it.
- An address is easy to hide behind another. It is a beginning, not a proof.

Both were tested against stand-ins, not yet with a real account.
