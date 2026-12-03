page 72020 "Container API"
{
    PageType = API;
    APIPublisher = 'harbourline';
    APIGroup = 'yard';
    APIVersion = 'v1.0';
    EntityName = 'container';
    EntitySetName = 'containers';
    SourceTable = Container;
    DelayedInsert = true;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(containerNo; Rec."Container No.") { }
                field(slot; Rec.Slot) { }
                field(kind; Rec.Kind) { }
            }
        }
    }
}
