# Who may do what

A role says what somebody may do, and it counts for the organisation, a project or one place in it.

## Roles

Everybody has one role in the organisation:

| Role          | What it may do                                               |
| ------------- | ------------------------------------------------------------ |
| Owner         | Everything, in every project                                 |
| Administrator | Runs the organisation. Sees a project only when added to it  |
| Member        | Works in the projects they were added to, and makes new ones |
| Auditor       | Reads the settings and the audit log, and no values          |
| No access     | Nothing until it is given                                    |

And one or more in each project, given under **Access**:

| Role          | What it may do                                        |
| ------------- | ----------------------------------------------------- |
| Administrator | Everything in this project                            |
| Developer     | Reads and changes secrets, and uses what is connected |
| Viewer        | Reads secrets and changes nothing                     |
| Names only    | Sees which secrets exist, never their values          |

People, groups and machines get access the same way. It can have an end, after which it is gone.

## Roles of your own

Under **People**, then **Roles**, choose the rights yourself. A rule can count for certain environments, folders, names or tags only, and it can forbid something that another rule allows. What is forbidden wins.

## Approvals

Under **Access**, then **Approvals**, protect a place, such as everything in production. From then on:

1. Somebody changes a secret there. Nothing happens yet, and a request opens.
2. The people you named see what would change. They approve or refuse.
3. After enough approvals the change is done, with the name of whoever asked.

A policy can ask for several steps, one after the other. In an emergency, those you allow can go on without an approval: they give a reason, and everybody who could have approved is told.

The same works for access: somebody asks for it for some hours, gets it after an approval, and it ends by itself.

## Machines

Make one identity for each program under **Machines**, give it a role in the project and choose how it signs in. AWS, Google Cloud, Azure, Kubernetes, GitHub and others vouch for their machines, so there is no token to store. [Builds](ci.md) has an example.

**Cut off** ends everything a leaked identity holds, everywhere, at once.

## Harder to get in

In the settings of the organisation:

- **Everybody needs a second factor.** Whoever has none sets one up before anything else.
- **Allowed networks.** Requests from anywhere else are refused, also with a token.
- [**Single sign-on**](single-sign-on.md), so an account ends when somebody leaves.
